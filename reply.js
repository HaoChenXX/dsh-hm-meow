/**
 * MeoW 可回复通知通道。
 *
 * 与主推送（单向、无鉴权、按昵称寻址）不同，回复通道需要 MeoW 的 Agent API Key，
 * 使用独立的管理端点拉取回复。三处触发点：
 *
 * - 每轮对话完成：询问要不要继续
 * - ask_user_question：需要用户选择
 * - approval/request：权限审批（必须由用户显式开启，且有时限）
 *
 * 设计约束：
 * - 拉取间隔不得低于 50 秒（MeoW 服务端限制）。
 * - 回复只投递给仍打开的会话；会话已关闭则放弃，不排队。
 * - 审批请求绝不单方面批准：只有 allowRemoteApproval 开启、且在等待窗口内
 *   收到明确的「允许」回复时才返回 allowed-once；否则一律交出决定权。
 */

const PUSH_BASE = 'https://api.chuckfang.com'
const MANAGE_BASE = 'https://api.chuckfang.com:12500'

/** MeoW 的 API Key 形态：mw_ + 22 位。 */
const API_KEY_RE = /^mw_[A-Za-z0-9_-]{22}$/

/** taskId 与 questionId 允许的字符。 */
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/

/** 选项 id 允许的字符。 */
const OPTION_ID_RE = /^[A-Za-z0-9_-]{1,16}$/

/** 拉取的最小间隔，MeoW 要求两次拉取之间至少 50 秒。 */
export const MIN_PULL_INTERVAL_MS = 50_000

/** 触发点类型。 */
export const REPLY_KIND = {
  TURN_END: 'turn-end',
  QUESTION: 'question',
  APPROVAL: 'approval',
}

/**
 * 哪些触发点是互斥单选语义。
 *
 * 审批（允许/拒绝）与继续确认（继续/结束）的分支天然互斥，手机端却允许
 * 一次勾选多个。问题类回复可能是多选，因此保持原样。
 */
const SINGLE_SELECT_KINDS = new Set([REPLY_KIND.APPROVAL, REPLY_KIND.TURN_END])

/** 从环境变量兜底读取配置（官方 skill 的约定）。 */
function envFallback() {
  return {
    key: typeof process.env.MEOW_AGENT_API_KEY === 'string' ? process.env.MEOW_AGENT_API_KEY.trim() : '',
    nickname: typeof process.env.MEOW_AGENT_NICKNAME === 'string' ? process.env.MEOW_AGENT_NICKNAME.trim() : '',
  }
}

/** 生成一个满足 MeoW 约束的任务 id。 */
export function newTaskId() {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (typeof uuid === 'string') return uuid
  // 退化路径：时间戳 + 随机后缀，仍满足 1-128 位字母数字与连字符。
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** 校验 API Key 形态。 */
export function isValidApiKey(key) {
  return typeof key === 'string' && API_KEY_RE.test(key.trim())
}

/**
 * 用 fetch 发一个 JSON 请求，返回 { status, headers, data }。
 * 永远不抛出：网络错误映射成 status 0。
 */
async function postJson(url, key, body, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json; charset=utf-8',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    })
    let data = null
    try {
      const text = await res.text()
      if (text) data = JSON.parse(text)
    } catch {
      data = null
    }
    return { status: res.status, headers: res.headers, data }
  } catch (err) {
    return { status: 0, headers: null, error: String((err && err.message) || err) }
  } finally {
    clearTimeout(timer)
  }
}

/** 把 MeoW 的响应归一成结果对象。 */
function normalizeResult(kind, res) {
  const { status, headers, data } = res
  const HEAD = (name) => {
    try {
      return headers && typeof headers.get === 'function' ? String(headers.get(name) || '') : ''
    } catch {
      return ''
    }
  }
  const bizStatus = data && typeof data.status === 'number' ? data.status : null

  if (status === 401) return { result: 'unauthorized', status }
  if (status === 403 || bizStatus === 403) return { result: 'forbidden', status }
  if (status === 429 || bizStatus === 429) {
    let retryAfter = 60
    const raw = HEAD('retry-after')
    if (raw) {
      const n = Number(raw)
      if (Number.isFinite(n) && n > 0) retryAfter = Math.min(3600, Math.round(n))
    }
    return { result: 'rate_limited', status, retryAfter }
  }

  if (kind === 'notify') {
    if (status === 200 && data && data.data === true) {
      const enabled = HEAD('x-meow-reply-enabled').toLowerCase() === 'true'
      const out = { result: enabled ? 'reply_enabled' : 'ordinary', status }
      const qid = HEAD('x-meow-reply-question-id')
      if (enabled && ID_RE.test(qid)) out.questionId = qid
      return out
    }
    return { result: 'error', status, businessStatus: bizStatus }
  }

  if (kind === 'pull') {
    if (status === 410) return { result: 'closed', status }
    if (status === 204) return { result: 'empty', status }
    if (status === 200 && data) {
      const messageId = typeof data.messageId === 'string' ? data.messageId : ''
      const text = typeof data.text === 'string' ? data.text : ''
      if (messageId && text) {
        const out = { result: 'message', messageId, text }
        const choice = parseChoice(text)
        if (choice) Object.assign(out, choice)
        return out
      }
      return { result: 'unconfirmed', status }
    }
    return { result: 'error', status, businessStatus: bizStatus }
  }

  if (status === 204 || status === 410) return { result: 'closed', status }
  return { result: 'error', status, businessStatus: bizStatus }
}

/**
 * 解析选项式回复（MeoW 把结构化答案放在 text 里的 JSON）。
 *
 * @param {string} text 回复原文
 * @param {{ singleSelect?: boolean }} [opts]
 *   singleSelect 为真时，选中多个选项一律判为无效。审批（允许/拒绝）与
 *   继续确认（继续/结束）都是互斥语义，手机端却允许多选；若放行，
 *   `includes('allow')` 会在用户同时勾选「允许」和「拒绝」时误判为批准。
 *   这种情况下宁可丢弃回复并让审批超时，也不替用户猜测意图。
 */
export function parseChoice(text, opts = {}) {
  if (typeof text !== 'string' || !text.startsWith('{')) return null
  let answer
  try {
    answer = JSON.parse(text)
  } catch {
    return null
  }
  if (!answer || typeof answer !== 'object' || answer.kind !== 'agent_choice') return null
  const questionId = answer.questionId
  const selected = answer.selectedOptionIds
  const note = answer.text
  if (typeof questionId !== 'string' || !ID_RE.test(questionId)) return null
  if (!Array.isArray(selected) || selected.length > 8) return null
  if (!selected.every((id) => typeof id === 'string' && OPTION_ID_RE.test(id))) return null
  if (new Set(selected).size !== selected.length) return null
  if (opts.singleSelect === true && selected.length > 1) return null
  if (typeof note !== 'string') return null
  if (!selected.length && !note.trim()) return null
  return {
    questionId,
    selectedOptionIds: selected,
    text: note,
    notifyOnCompletion: answer.notifyOnCompletion === true,
  }
}

/**
 * 回复通道。
 *
 * 由 apply 创建并持有；所有定时器与网络请求都通过 effect 释放。
 */
export function createReplyChannel(options) {
  const {
    log,
    readCredential,
    resolveAgent,
    now = () => Date.now(),
  } = options

  /** taskId -> { sessionId, kind, questionId, options, createdAt, lastPullAt, waiting } */
  const tasks = new Map()
  let disposed = false
  let timer = null
  let cfg = {
    enabled: false,
    pollMs: MIN_PULL_INTERVAL_MS,
    timeoutMs: 12000,
    titlePrefix: 'DSH',
    category: 'Agent通知',
  }

  /** 读取凭据（凭证服务优先，环境变量兜底）。 */
  async function credentials() {
    const env = envFallback()
    let key = env.key
    let nickname = env.nickname
    try {
      const stored = await readCredential()
      if (stored && typeof stored === 'object') {
        if (typeof stored.key === 'string' && stored.key.trim()) key = stored.key.trim()
        if (typeof stored.nickname === 'string' && stored.nickname.trim()) nickname = stored.nickname.trim()
      }
    } catch {
      /* 凭据服务不可用时用环境变量 */
    }
    return { key, nickname }
  }

  /** 发送一条可回复通知。 */
  async function notify({ taskId, title, message, options: choices, sessionId, kind, questionId }) {
    const cred = await credentials()
    if (!isValidApiKey(cred.key)) {
      return { result: 'no-key' }
    }
    if (!cred.nickname) {
      return { result: 'no-nickname' }
    }
    const body = { taskId, title, msg: message, category: cfg.category }
    if (Array.isArray(choices) && choices.length) {
      const qid = questionId || newTaskId()
      body.replyOptions = { questionId: qid, options: choices }
    }
    const url = `${PUSH_BASE}/${encodeURIComponent(cred.nickname)}`
    const res = await postJson(url, cred.key, body, cfg.timeoutMs)
    const out = normalizeResult('notify', res)
    if (out.result === 'reply_enabled') {
      tasks.set(taskId, {
        sessionId: sessionId || '',
        kind: kind || REPLY_KIND.TURN_END,
        questionId: out.questionId || questionId || '',
        options: Array.isArray(choices) ? choices : [],
        createdAt: now(),
        lastPullAt: 0,
      })
      ensureTimer()
    }
    return out
  }

  /** 拉取一次某任务的回复。 */
  async function pull(taskId) {
    const cred = await credentials()
    if (!isValidApiKey(cred.key) || !cred.nickname) return { result: 'no-key' }
    const body = { taskId, nickname: cred.nickname }
    const res = await postJson(`${MANAGE_BASE}/agent/replies/pull`, cred.key, body, cfg.timeoutMs)
    return normalizeResult('pull', res)
  }

  /** 关闭任务，清掉积压回复。 */
  async function close(taskId) {
    const cred = await credentials()
    if (!isValidApiKey(cred.key) || !cred.nickname) return { result: 'no-key' }
    const body = { taskId, nickname: cred.nickname }
    const res = await postJson(`${MANAGE_BASE}/agent/tasks/close`, cred.key, body, cfg.timeoutMs)
    tasks.delete(taskId)
    if (!tasks.size) stopTimer()
    return normalizeResult('close', res)
  }

  function ensureTimer() {
    if (timer || disposed) return
    timer = setInterval(tick, cfg.pollMs)
    if (timer.unref) timer.unref()
  }

  function stopTimer() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  /**
   * 轮询节拍。
   *
   * 按创建时间依次处理任务；每个任务自身也保证两次拉取间隔不小于
   * pollMs，因此多任务并发时总请求数受节拍器约束而不是翻倍。
   */
  async function tick() {
    if (disposed || !cfg.enabled) return
    const list = [...tasks.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)
    for (const [taskId, task] of list) {
      if (disposed) return
      if (now() - task.lastPullAt < cfg.pollMs) continue
      task.lastPullAt = now()
      let result
      try {
        result = await pull(taskId)
      } catch (err) {
        log({ kind: 'reply-pull-error', taskId, error: String((err && err.message) || err) })
        continue
      }
      if (result.result === 'empty') continue
      if (result.result === 'rate_limited') continue
      if (result.result === 'closed') {
        tasks.delete(taskId)
        continue
      }
      if (result.result === 'message') {
        tasks.delete(taskId)
        try {
          await deliver(task, result)
        } catch (err) {
          log({ kind: 'reply-deliver-error', taskId, error: String((err && err.message) || err) })
        }
        continue
      }
      if (result.result === 'unauthorized' || result.result === 'forbidden') {
        log({ kind: 'reply-pull-denied', taskId, result: result.result })
        tasks.delete(taskId)
      }
    }
    if (!tasks.size) stopTimer()
  }

  /** 把回复交给调用方处理（注入原会话或作答）。 */
  async function deliver(task, message) {
    // 互斥语义的触发点被多选时，不能替用户猜意图：丢弃并让上层按超时处理。
    if (
      SINGLE_SELECT_KINDS.has(task.kind) &&
      Array.isArray(message.selectedOptionIds) &&
      message.selectedOptionIds.length > 1
    ) {
      log({ kind: 'reply-dropped', taskId: task.kind, reason: 'multiple-options-selected' })
      return
    }
    const agent = await resolveAgent(task.sessionId)
    if (!agent) {
      log({ kind: 'reply-dropped', taskId: task.kind, reason: 'session-closed' })
      return
    }
    await options.onReply({ task, message, agent })
  }

  return {
    configure(next) {
      cfg = { ...cfg, ...next }
      if (!cfg.enabled) {
        stopTimer()
      } else if (tasks.size) {
        ensureTimer()
      }
    },
    notify,
    pull,
    close,
    /** 当前活跃任务快照，供状态路由展示。 */
    snapshot() {
      return [...tasks.entries()].map(([taskId, t]) => ({
        taskId,
        kind: t.kind,
        sessionId: t.sessionId,
        createdAt: t.createdAt,
      }))
    },
    hasTasks() {
      return tasks.size > 0
    },
    dispose() {
      disposed = true
      stopTimer()
      tasks.clear()
    },
  }
}
