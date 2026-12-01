/**
 * MeoW push notifications for DeepSeek Harness (host plugin).
 *
 * Watches the durable session log and pushes task completion plus key progress
 * to a phone through the MeoW (鸿蒙) push API: https://api.chuckfang.com
 *
 * Design notes
 * - Everything is driven by `session/event` (post-commit, fire-and-forget).
 *   The handler must never throw and never block: work is queued.
 * - MeoW rate limits a non-member account to 1 request / 3 s, 15 / min,
 *   60 / hour, 1000 / day, so all sends go through one throttled queue.
 * - Every send attempt is appended as one JSON line to a log file so the
 *   integration can be verified without access to the phone.
 */
import http from 'node:http'
import https from 'node:https'
import { appendFile, mkdir } from 'node:fs/promises'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createReplyChannel, isValidApiKey, newTaskId, REPLY_KIND } from './reply.js'

/**
 * 凭据记录键：MeoW Agent API Key 存在 credentials 里，不进配置。
 *
 * 必须是 `<scope>/<id>` 两段，每段匹配 /^[a-z][a-z0-9-]*$/。DSH 的
 * credentials-local 在启动加载时对每个记录键调用 parseCredentialKey，
 * 键里没有斜杠会抛 TypeError，导致整个 credentials 服务激活失败、
 * 依赖它的必需插件全部阻塞、应用起不来。写入路径不校验，所以写错的
 * 键要到下次启动才炸。scope 用本插件名，id 用 default。
 */
const CREDENTIAL_KEY = 'dsh-hm-meow/default'

/** 当前启用的回复通道，供状态路由与设置界面读取。 */
let replyChannelRef = null

/** 通道的销毁 effect 是否已注册；补建时不重复挂。 */
let replyChannelRegistered = false

const DEFAULTS = {
  enabled: true,
  // 必须由用户填写自己的 MeoW 昵称；留空时插件不发送任何推送。
  nickname: '',
  apiBase: 'https://api.chuckfang.com',
  titlePrefix: 'DSH',
  notifyOnActivate: true,
  notifyTurnEnd: true,
  notifyTodoProgress: true,
  notifyGoal: true,
  notifyDeliverables: true,
  notifyTeamTasks: false,
  skipSubagents: true,
  includeSummary: true,
  showCwd: true,
  maxSummaryChars: 280,
  maxMessageChars: 900,
  minIntervalMs: 3000,
  maxPerMinute: 15,
  maxPerHour: 60,
  maxPerDay: 1000,
  todoCooldownMs: 60000,
  heartbeatMs: 180000,
  queueLimit: 32,
  timeoutMs: 10000,
  dryRun: false,
  logPath: '',
  verbose: false,
  // 消息格式（MeoW 原生支持 msgType=html 与自定义分类 category）
  msgType: 'text',
  htmlHeight: 200,
  category: '',
  /** 消息模板：每行一个 "标签：值" 的默认渲染由 lines 生成；模板为空则用内置格式。 */
  template: '',
  // ---- 回复通道（可回复通知）----
  /** 回复功能总开关；关闭时走原有单向推送。 */
  enableReply: false,
  /** 单独、更严格的开关：允许在手机上批准权限请求。默认关闭。 */
  allowRemoteApproval: false,
  /** 审批等待上限；超时即交出决定权给网页流程。 */
  approvalWaitMs: 120000,
  /** 拉取间隔，不低于 MeoW 的 50 秒下限。 */
  replyPollMs: 50000,
  /** 每轮完成后单独推送「是否继续工作」的确认。 */
  confirmAfterTurn: true,
}

const STATUS_LABEL = {
  completed: '✅ 已完成',
  error: '❌ 出错',
  aborted: '⏹ 已中止',
  blocked: '⛔ 被阻塞',
  'max-tokens': '⚠️ 达到输出上限',
  interrupted: '⏸ 被中断',
  forked: '🌿 已分叉',
}

const GOAL_PHASE = {
  active: '进行中',
  paused: '已暂停',
  blocked: '受阻',
  complete: '已完成',
}

const GOAL_LABEL = {
  create: '新建',
  edit: '更新',
  pause: '暂停',
  resume: '继续',
  complete: '已完成',
  block: '受阻',
  clear: '清除',
}

/** Coerce config without trusting its types. */
function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const str = (v, d) => (typeof v === 'string' && v.trim() ? v.trim() : d)
  const bool = (v, d) => (typeof v === 'boolean' ? v : d)
  const num = (v, d, min, max) => {
    const n = typeof v === 'number' ? v : Number(v)
    if (!Number.isFinite(n)) return d
    return Math.min(max, Math.max(min, n))
  }
  const cfg = {
    enabled: bool(src.enabled, DEFAULTS.enabled),
    nickname: str(src.nickname, DEFAULTS.nickname).replace(/\//g, ''),
    apiBase: str(src.apiBase, DEFAULTS.apiBase).replace(/\/+$/, ''),
    titlePrefix: str(src.titlePrefix, DEFAULTS.titlePrefix),
    notifyOnActivate: bool(src.notifyOnActivate, DEFAULTS.notifyOnActivate),
    notifyTurnEnd: bool(src.notifyTurnEnd, DEFAULTS.notifyTurnEnd),
    notifyTodoProgress: bool(src.notifyTodoProgress, DEFAULTS.notifyTodoProgress),
    notifyGoal: bool(src.notifyGoal, DEFAULTS.notifyGoal),
    notifyDeliverables: bool(src.notifyDeliverables, DEFAULTS.notifyDeliverables),
    notifyTeamTasks: bool(src.notifyTeamTasks, DEFAULTS.notifyTeamTasks),
    skipSubagents: bool(src.skipSubagents, DEFAULTS.skipSubagents),
    includeSummary: bool(src.includeSummary, DEFAULTS.includeSummary),
    showCwd: bool(src.showCwd, DEFAULTS.showCwd),
    maxSummaryChars: Math.round(num(src.maxSummaryChars, DEFAULTS.maxSummaryChars, 40, 2000)),
    maxMessageChars: Math.round(num(src.maxMessageChars, DEFAULTS.maxMessageChars, 80, 4000)),
    minIntervalMs: Math.round(num(src.minIntervalMs, DEFAULTS.minIntervalMs, 1000, 60000)),
    maxPerMinute: Math.round(num(src.maxPerMinute, DEFAULTS.maxPerMinute, 1, 15)),
    maxPerHour: Math.round(num(src.maxPerHour, DEFAULTS.maxPerHour, 1, 60)),
    maxPerDay: Math.round(num(src.maxPerDay, DEFAULTS.maxPerDay, 1, 1000)),
    todoCooldownMs: Math.round(num(src.todoCooldownMs, DEFAULTS.todoCooldownMs, 0, 3600000)),
    heartbeatMs: Math.round(num(src.heartbeatMs, DEFAULTS.heartbeatMs, 0, 86400000)),
    queueLimit: Math.round(num(src.queueLimit, DEFAULTS.queueLimit, 4, 200)),
    timeoutMs: Math.round(num(src.timeoutMs, DEFAULTS.timeoutMs, 1000, 60000)),
    dryRun: bool(src.dryRun, DEFAULTS.dryRun),
    verbose: bool(src.verbose, DEFAULTS.verbose),
    msgType: src.msgType === 'html' ? 'html' : 'text',
    htmlHeight: Math.round(num(src.htmlHeight, DEFAULTS.htmlHeight, 100, 2000)),
    // MeoW: 去除首尾空白后最多 10 个字符，空串表示不分类。
    category: (() => {
      const raw = typeof src.category === 'string' ? src.category.trim() : ''
      return Array.from(raw).slice(0, 10).join('')
    })(),
    template: typeof src.template === 'string' ? src.template.slice(0, 4000) : '',
    enableReply: bool(src.enableReply, DEFAULTS.enableReply),
    allowRemoteApproval: bool(src.allowRemoteApproval, DEFAULTS.allowRemoteApproval),
    approvalWaitMs: Math.round(num(src.approvalWaitMs, DEFAULTS.approvalWaitMs, 15000, 600000)),
    replyPollMs: Math.round(num(src.replyPollMs, DEFAULTS.replyPollMs, 50000, 600000)),
    confirmAfterTurn: bool(src.confirmAfterTurn, DEFAULTS.confirmAfterTurn),
  }
  cfg.logPath = str(src.logPath, join(homedir(), '.dsh', 'meow-notify', 'outbox.jsonl'))
  return cfg
}

/** Strip control characters and collapse whitespace. */
function tidy(text) {
  return String(text ?? '')
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function clip(text, max) {
  const t = tidy(text)
  if (t.length <= max) return t
  return `${t.slice(0, Math.max(1, max - 1))}…`
}

function clampBlock(text, max) {
  if (text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  const rs = s % 60
  if (m < 60) return rs ? `${m} 分 ${rs} 秒` : `${m} 分钟`
  const h = Math.floor(m / 60)
  const rm = m % 60
  return rm ? `${h} 小时 ${rm} 分` : `${h} 小时`
}

/** Concatenate the text blocks of one message. */
function messageText(message) {
  const content = message && Array.isArray(message.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join(' ')
}

/** POST one push through the MeoW API. Never rejects. */
function postMeow(cfg, title, msg) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    // 未配置昵称时不发请求：MeoW 只靠昵称寻址，空昵称必然失败。
    if (!cfg.nickname) {
      finish({ ok: false, status: 0, error: '未配置 MeoW 昵称，请在设置面板填写' })
      return
    }
    let url
    try {
      const base = new URL(`${cfg.apiBase}/${encodeURIComponent(cfg.nickname)}/${encodeURIComponent(title)}`)
      // msgType / htmlHeight / category 是查询参数，不属于 JSON 正文。
      if (cfg.msgType === 'html') {
        base.searchParams.set('msgType', 'html')
        base.searchParams.set('htmlHeight', String(cfg.htmlHeight))
      }
      if (cfg.category) base.searchParams.set('category', cfg.category)
      url = base
    } catch (err) {
      finish({ ok: false, status: 0, error: `bad url: ${err && err.message}` })
      return
    }
    const body = Buffer.from(
      JSON.stringify(cfg.msgType === 'html' ? { title, msg, category: cfg.category || undefined } : { title, msg }),
      'utf8',
    )
    const transport = url.protocol === 'http:' ? http : https
    let req
    try {
      req = transport.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (url.protocol === 'http:' ? 80 : 443),
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-length': body.length,
            'user-agent': 'dsh-meow-notify/1.0',
          },
          timeout: cfg.timeoutMs,
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            let status = res.statusCode ?? 0
            let apiMsg = ''
            try {
              const parsed = JSON.parse(text)
              if (typeof parsed.status === 'number') status = parsed.status
              if (typeof parsed.msg === 'string') apiMsg = parsed.msg
            } catch {
              /* non-JSON response; keep the HTTP status */
            }
            finish({ ok: status === 200, status, http: res.statusCode ?? 0, msg: apiMsg, raw: text.slice(0, 200) })
          })
          res.on('error', (err) => finish({ ok: false, status: 0, error: err && err.message }))
        },
      )
    } catch (err) {
      finish({ ok: false, status: 0, error: err && err.message })
      return
    }
    reqs.add(req)
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (err) => finish({ ok: false, status: 0, error: err && err.message }))
    req.on('close', () => reqs.delete(req))
    req.write(body)
    req.end()
  })
}

const reqs = new Set()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 消息模板占位符。
 *
 * 模板形如：
 *   {status}｜{session}
 *   {duration} · {steps} 步
 *   {summary}
 *
 * 未知占位符原样保留，渲染后为空字段的整行会被丢弃，避免出现 "耗时：" 这样的空标签。
 */
const TEMPLATE_FIELDS = [
  'status',
  'session',
  'duration',
  'steps',
  'tools',
  'summary',
  'cwd',
  'turn',
  'files',
  'goal',
  'progress',
  'text',
]

const TEMPLATE_HELP = {
  status: '状态（✅ 已完成 / ❌ 出错 …）',
  session: '会话标题',
  duration: '本轮耗时',
  steps: '执行步数',
  tools: '工具调用次数',
  summary: '最后一段回复摘要',
  cwd: '工作目录',
  turn: '轮次',
  files: '交付文件列表',
  goal: '目标文本',
  progress: '待办进度（3/5）',
  text: '原始正文（内置格式）',
}

/**
 * 用变量表渲染一个模板。
 *
 * - `{name}` 替换为变量值；未知 `{name}` 原样保留。
 * - 渲染后整行为空（只剩标签或空白）则丢弃该行。
 */
function renderTemplate(template, vars) {
  const source = typeof template === 'string' ? template : ''
  if (!source.trim()) return ''
  const filled = source.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (whole, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return whole
    const value = vars[name]
    return value === null || value === undefined ? '' : String(value)
  })
  const out = []
  for (const raw of filled.split(/\r?\n/)) {
    const line = raw.trimEnd()
    // 丢掉只剩标点／标签、没有任何实际内容的行。
    const content = line.replace(/[\\s:：|·\-—,，、。]+/g, '')
    if (!content) continue
    out.push(line)
  }
  return out.join('\n')
}

/** Escape text for the HTML message mode. */
function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Turn a plain multi-line message into the HTML shape MeoW renders. */
function toHtmlMessage(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const first = lines.shift() || ''
  const rest = lines.filter((l) => l.trim())
  const head = `<p><b>${escapeHtml(first)}</b></p>`
  if (!rest.length) return head
  const items = rest.map((line) => `<li>${escapeHtml(line)}</li>`).join('')
  return `${head}<ul>${items}</ul>`
}


/**
 * Register the notification plugin.
 * @param ctx - Harness host context.
 * @param config - row config from cordis.patch.yml.
 */
export function apply(ctx, config) {
  const cfg = normalizeConfig(config)
  if (!cfg.enabled) return

  let disposed = false
  const sessions = new Map()
  const queue = []
  const sentAt = []
  let pumping = false
  let logChain = Promise.resolve()
  let backoffUntil = 0

  // Live status surface: read by the Client half through GET /meow-notify/status.
  const live = {
    startedAt: Date.now(),
    lastPushAt: 0,
    lastKind: '',
    lastTitle: '',
    lastOk: null,
    lastStatus: 0,
    lastError: '',
    sentOk: 0,
    sentFail: 0,
  }

  const statePath = join(dirname(cfg.logPath), 'state.json')

  function readState() {
    try {
      return JSON.parse(readFileSync(statePath, 'utf8')) || {}
    } catch {
      return {}
    }
  }

  function writeState(next) {
    try {
      mkdirSync(dirname(statePath), { recursive: true })
      writeFileSync(statePath, JSON.stringify(next))
    } catch {
      /* best effort */
    }
  }

  // Per-conversation mute: a session listed here never produces a push, while
  // every other session keeps working. Persisted next to the outbox log so the
  // choice survives both a plugin reload and a DSH restart.
  const mutedSessions = new Set(
    Array.isArray(readState().muted) ? readState().muted.filter((id) => typeof id === 'string' && id) : [],
  )

  function isMuted(sessionId) {
    if (!sessionId) return false
    return mutedSessions.has(String(sessionId))
  }

  function persistMuted() {
    const prev = readState()
    writeState({ ...prev, muted: [...mutedSessions] })
  }

  function setMuted(sessionId, value) {
    const id = String(sessionId || '')
    if (!id) return false
    if (value) {
      if (mutedSessions.has(id)) return false
      mutedSessions.add(id)
      // Drop anything still queued for this conversation: muting takes effect now,
      // not after the backlog has drained.
      for (let i = queue.length - 1; i >= 0; i--) {
        if (String(queue[i].sessionId || '') === id) queue.splice(i, 1)
      }
    } else {
      if (!mutedSessions.has(id)) return false
      mutedSessions.delete(id)
    }
    persistMuted()
    return true
  }

  function log(record) {
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`
    logChain = logChain
      .then(async () => {
        await mkdir(dirname(cfg.logPath), { recursive: true })
        await appendFile(cfg.logPath, line, 'utf8')
      })
      .catch(() => {})
    if (cfg.verbose) console.log(`[meow-notify] ${line.trim()}`)
  }

  function windowWait(now, windowMs, max) {
    const recent = sentAt.filter((t) => now - t < windowMs)
    if (recent.length < max) return 0
    return recent[0] + windowMs - now
  }

  function msUntilAllowed() {
    const now = Date.now()
    let wait = Math.max(0, backoffUntil - now)
    if (sentAt.length) {
      const last = sentAt[sentAt.length - 1]
      wait = Math.max(wait, last + cfg.minIntervalMs - now)
    }
    wait = Math.max(wait, windowWait(now, 60000, cfg.maxPerMinute))
    wait = Math.max(wait, windowWait(now, 3600000, cfg.maxPerHour))
    wait = Math.max(wait, windowWait(now, 86400000, cfg.maxPerDay))
    return Math.max(0, wait)
  }

  function enqueue(item) {
    if (disposed) return
    if (isMuted(item.sessionId)) return
    // 用户自定义模板优先；没有模板或渲染结果为空时退回内置格式。
    let msg = item.msg
    if (cfg.template && cfg.template.trim()) {
      const rendered = renderTemplate(cfg.template, {
        ...(item.vars || {}),
        text: item.msg,
      })
      if (rendered) msg = rendered
    }
    if (cfg.msgType === 'html') msg = toHtmlMessage(msg)
    const entry = {
      key: item.key,
      sessionId: item.sessionId ? String(item.sessionId) : '',
      title: clip(item.title, 48) || cfg.titlePrefix,
      msg: clampBlock(msg, cfg.maxMessageChars),
      priority: item.priority ?? 2,
      kind: item.kind ?? 'progress',
      enqueuedAt: Date.now(),
    }
    if (!entry.msg) return
    const existing = queue.findIndex((q) => q.key === entry.key)
    if (existing >= 0) {
      queue[existing] = entry
    } else if (queue.length >= cfg.queueLimit) {
      let victim = 0
      for (let i = 1; i < queue.length; i++) {
        if (queue[i].priority < queue[victim].priority) victim = i
        else if (queue[i].priority === queue[victim].priority && queue[i].enqueuedAt < queue[victim].enqueuedAt) victim = i
      }
      if (queue[victim].priority > entry.priority) return
      queue.splice(victim, 1)
      queue.push(entry)
    } else {
      queue.push(entry)
    }
    void pump()
  }

  async function pump() {
    if (pumping || disposed) return
    pumping = true
    try {
      while (queue.length && !disposed) {
        const wait = msUntilAllowed()
        if (wait > 0) {
          await sleep(Math.min(wait, 30000))
          continue
        }
        const item = queue.shift()
        if (!item) break
        if (cfg.dryRun) {
          log({ kind: item.kind, title: item.title, msg: item.msg, result: { dryRun: true } })
          live.sentOk += 1
          live.lastPushAt = Date.now()
          live.lastKind = item.kind
          live.lastTitle = item.title
          live.lastOk = true
          live.lastStatus = 0
          live.lastError = ''
          continue
        }
        const result = await postMeow(cfg, item.title, item.msg)
        sentAt.push(Date.now())
        while (sentAt.length && Date.now() - sentAt[0] > 86400000) sentAt.shift()
        log({ kind: item.kind, title: item.title, msg: item.msg, result })
        live.lastPushAt = Date.now()
        live.lastKind = item.kind
        live.lastTitle = item.title
        live.lastOk = Boolean(result.ok)
        live.lastStatus = result.status || 0
        live.lastError = result.ok ? '' : String(result.msg || result.error || `status ${result.status || 0}`)
        if (result.ok) live.sentOk += 1
        else live.sentFail += 1
        if (!result.ok && (result.status === 429 || result.status === 403)) {
          backoffUntil = Date.now() + (result.status === 429 ? 60000 : 5000)
        }
      }
    } finally {
      pumping = false
    }
  }

  function stateFor(session) {
    const id = String(session && session.id ? session.id : 'unknown')
    let st = sessions.get(id)
    if (!st) {
      st = {
        id,
        title: '',
        turn: 0,
        turnStartedAt: 0,
        steps: 0,
        toolCalls: 0,
        toolErrors: 0,
        lastText: '',
        lastTool: '',
        lastTodoKey: '',
        lastTodoCompleted: 0,
        lastTodoSentAt: 0,
        lastHeartbeatAt: 0,
        cwd: '',
        isSubagent: false,
      }
      sessions.set(id, st)
      if (sessions.size > 200) {
        const oldest = sessions.keys().next().value
        if (oldest !== undefined && oldest !== id) sessions.delete(oldest)
      }
    }
    return st
  }

  function headerOf(session) {
    try {
      return (session && session.header) || {}
    } catch {
      return {}
    }
  }

  function titleOf(st, session) {
    if (st.title) return clip(st.title, 60)
    const header = headerOf(session)
    if (header.cwd) return clip(basename(String(header.cwd)), 60)
    return `会话 ${st.id.slice(0, 8)}`
  }

  function notificationTitle(st, session, suffix) {
    return `${cfg.titlePrefix}${suffix ? ` ${suffix}` : ''} · ${titleOf(st, session)}`
  }

  /** 供模板使用的公共变量。 */
  function baseVars(st, session) {
    return {
      session: titleOf(st, session || {}),
      cwd: st.cwd || '',
      turn: st.turn ? String(st.turn) : '',
      steps: String(st.steps || 0),
      tools: `${st.toolCalls || 0}${st.toolErrors ? `（失败 ${st.toolErrors}）` : ''}`,
    }
  }

  function handleTurnEnd(st, session, data) {
    if (!cfg.notifyTurnEnd) return
    const reason = data && data.reason && typeof data.reason === 'object' ? data.reason : { kind: 'completed' }
    const kind = typeof reason.kind === 'string' ? reason.kind : 'completed'
    const statusText = STATUS_LABEL[kind] ?? `结束（${kind}）`
    const lines = [`会话：${titleOf(st, session)}`]
    const turn = Number.isFinite(data && data.turn) ? data.turn : st.turn
    lines.push(`状态：${statusText}${turn ? `（第 ${turn} 轮）` : ''}`)
    let durationText = ''
    if (st.turnStartedAt) {
      const elapsed = Date.now() - st.turnStartedAt
      if (elapsed >= 2000) {
        durationText = fmtDuration(elapsed)
        lines.push(`耗时：${durationText}`)
      }
    }
    const stats = []
    if (st.steps) stats.push(`${st.steps} 步`)
    stats.push(`${st.toolCalls} 次工具调用${st.toolErrors ? `（失败 ${st.toolErrors}）` : ''}`)
    lines.push(`过程：${stats.join('，')}`)
    if (kind === 'error' && reason.error && reason.error.message) lines.push(`错误：${clip(reason.error.message, 140)}`)
    if (cfg.includeSummary && st.lastText) lines.push(`摘要：${clip(st.lastText, cfg.maxSummaryChars)}`)
    if (cfg.showCwd && st.cwd) lines.push(`目录：${clip(st.cwd, 80)}`)
    enqueue({
      key: `turn:${st.id}:${turn || st.turnStartedAt}`,
      sessionId: st.id,
      title: notificationTitle(st, session, STATUS_LABEL[kind] ? STATUS_LABEL[kind].replace(/^\S+\s/g, '') : '结束'),
      msg: lines.join('\n'),
      vars: {
        ...baseVars(st, session),
        status: statusText,
        duration: durationText,
        summary: cfg.includeSummary && st.lastText ? clip(st.lastText, cfg.maxSummaryChars) : '',
        cwd: cfg.showCwd ? st.cwd || '' : '',
        turn: turn ? String(turn) : '',
      },
      priority: 3,
      kind: 'turn-end',
    })
  }

  function handleTodos(st, session, todos) {
    if (!cfg.notifyTodoProgress) return
    const list = Array.isArray(todos) ? todos.filter((t) => t && typeof t.content === 'string') : []
    if (!list.length) return
    const done = list.filter((t) => t.status === 'completed').length
    const doing = list.find((t) => t.status === 'in_progress')
    const pending = list.filter((t) => t.status === 'pending')
    const key = `${done}/${list.length}|${doing ? doing.content : ''}|${pending.length}`
    const progressed = done > st.lastTodoCompleted
    const started = Boolean(doing) && key !== st.lastTodoKey
    if (!progressed && !started) {
      st.lastTodoCompleted = Math.max(st.lastTodoCompleted, done)
      return
    }
    const now = Date.now()
    st.lastTodoCompleted = Math.max(st.lastTodoCompleted, done)
    if (now - st.lastTodoSentAt < cfg.todoCooldownMs) return
    st.lastTodoSentAt = now
    st.lastTodoKey = key
    const lines = [`会话：${titleOf(st, session)}`, `进度：${done}/${list.length} 已完成${pending.length ? `，${pending.length} 待办` : ''}`]
    if (doing) lines.push(`进行中：${clip(doing.content, 120)}`)
    const rest = pending.filter((t) => !doing || t.content !== doing.content).slice(0, 3)
    if (rest.length) lines.push(['待完成：', ...rest.map((t) => `· ${clip(t.content, 60)}`)].join('\n'))
    enqueue({
      key: `todo:${st.id}`,
      sessionId: st.id,
      title: notificationTitle(st, session, '进度'),
      msg: lines.join('\n'),
      vars: {
        ...baseVars(st, session),
        progress: `${done}/${list.length}`,
        status: doing ? `进行中：${clip(doing.content, 120)}` : `${done}/${list.length} 已完成`,
      },
      priority: 2,
      kind: 'todo-progress',
    })
  }

  function handleGoal(st, session, data) {
    if (!cfg.notifyGoal || !data || typeof data !== 'object') return
    const operation = typeof data.operation === 'string' ? data.operation : 'edit'
    const goal = data.goal && typeof data.goal === 'object' ? data.goal : null
    if (!goal && operation !== 'clear') return
    const lines = [`会话：${titleOf(st, session)}`]
    if (goal) {
      if (typeof goal.objective === 'string' && goal.objective.trim()) lines.push(`目标：${clip(goal.objective, 180)}`)
      if (typeof goal.phase === 'string') lines.push(`阶段：${GOAL_PHASE[goal.phase] ?? goal.phase}`)
      if (Number.isFinite(data.roundsStarted)) lines.push(`已完成轮次：${data.roundsStarted}`)
      if (goal.blockedReason && typeof goal.blockedReason.message === 'string') lines.push(`受阻原因：${clip(goal.blockedReason.message, 140)}`)
    } else {
      lines.push('目标已清除')
    }
    enqueue({
      key: `goal:${st.id}`,
      sessionId: st.id,
      title: notificationTitle(st, session, `目标${GOAL_LABEL[operation] ?? operation}`),
      msg: lines.join('\n'),
      vars: {
        ...baseVars(st, session),
        status: `目标${GOAL_LABEL[operation] ?? operation}`,
        goal: goal && typeof goal.objective === 'string' ? clip(goal.objective, 180) : '',
        progress: goal && typeof goal.phase === 'string' ? GOAL_PHASE[goal.phase] ?? goal.phase : '',
      },
      priority: operation === 'complete' || operation === 'block' ? 3 : 2,
      kind: `goal-${operation}`,
    })
  }

  function handleDeliverables(st, session, data, turn) {
    if (!cfg.notifyDeliverables || !data || typeof data !== 'object') return
    const files = Array.isArray(data.files) ? data.files.filter((f) => f && typeof f.path === 'string') : []
    if (!files.length) return
    const lines = [`会话：${titleOf(st, session)}`, `交付物：${files.length} 个文件`]
    for (const file of files.slice(0, 5)) lines.push(`· ${clip(basename(file.path), 90)}`)
    enqueue({
      key: `deliverables:${st.id}:${turn ?? 0}`,
      sessionId: st.id,
      title: notificationTitle(st, session, '交付'),
      msg: lines.join('\n'),
      vars: {
        ...baseVars(st, session),
        status: `交付 ${files.length} 个文件`,
        files: files.slice(0, 5).map((f) => basename(f.path)).join('\n'),
      },
      priority: 3,
      kind: 'deliverables',
    })
  }

  function handleTeamTask(st, session, data) {
    if (!cfg.notifyTeamTasks || !data || typeof data !== 'object') return
    const task = data.task && typeof data.task === 'object' ? data.task : null
    if (!task || task.status !== 'completed' || typeof task.subject !== 'string') return
    enqueue({
      key: `team:${String(task.id ?? task.subject)}`,
      sessionId: st.id,
      title: notificationTitle(st, session, '团队任务'),
      msg: `会话：${titleOf(st, session)}\n任务完成：${clip(task.subject, 180)}`,
      vars: {
        ...baseVars(st, session),
        status: '团队任务完成',
        summary: clip(task.subject, 180),
      },
      priority: 2,
      kind: 'team-task',
    })
  }

  function onSessionEvent(session, event) {
    if (disposed || !event || typeof event !== 'object') return
    try {
      const st = stateFor(session)
      if (!st.cwd) {
        const header = headerOf(session)
        st.cwd = typeof header.cwd === 'string' ? header.cwd : ''
        st.isSubagent = header.origin === 'subagent'
      }
      if (cfg.skipSubagents && st.isSubagent) return
      const type = event.type
      const data = event.data
      switch (type) {
        case 'turn/start': {
          st.turn = Number.isFinite(data && data.turn) ? data.turn : st.turn + 1
          st.turnStartedAt = typeof event.time === 'number' ? event.time : Date.now()
          st.steps = 0
          st.toolCalls = 0
          st.toolErrors = 0
          st.lastText = ''
          st.lastTool = ''
          st.lastHeartbeatAt = st.turnStartedAt
          return
        }
        case 'step/end': {
          st.steps += 1
          return
        }
        case 'assistant/message': {
          const text = messageText(data && data.message)
          if (text && data && data.interrupted !== true) st.lastText = text
          return
        }
        case 'tool/call': {
          st.toolCalls += 1
          if (data && typeof data.name === 'string') st.lastTool = data.name
          // ask_user_question 出现时，把问题同步推到手机，允许手机上选择。
          if (cfg.enableReply && data && data.name === 'ask_user_question') {
            void requestQuestionReply(st, session, data)
          }
          return
        }
        case 'tool/result': {
          const error = data && (data.error || (data.message && data.message.isError === true))
          if (error) st.toolErrors += 1
          return
        }
        case 'session/title': {
          if (data && typeof data.title === 'string' && data.title.trim()) st.title = data.title
          return
        }
        case 'todo/write': {
          handleTodos(st, session, data && data.todos)
          return
        }
        case 'goal/change': {
          handleGoal(st, session, data)
          return
        }
        case 'deliverables/presented': {
          handleDeliverables(st, session, data, st.turn)
          return
        }
        case 'team/task': {
          handleTeamTask(st, session, data)
          return
        }
        case 'turn/end': {
          handleTurnEnd(st, session, data)
          const reason = data && data.reason && typeof data.reason === 'object' ? data.reason : {}
          // 回复功能开启时，每轮完成另发一条「是否继续」的可回复确认。
          if (cfg.enableReply && cfg.confirmAfterTurn && reason.kind === 'completed') {
            void requestContinueConfirmation(st, session)
          }
          if (reason.kind !== 'error') st.lastText = ''
          st.turnStartedAt = 0
          st.lastTodoKey = ''
          st.lastTodoCompleted = 0
          st.lastTodoSentAt = 0
          return
        }
        default:
      }
    } catch (err) {
      log({ kind: 'handler-error', error: String((err && err.message) || err) })
    }
  }

  /** Heartbeat for still-running turns: the "key progress" signal. */
  function tickHeartbeat() {
    if (disposed || !cfg.heartbeatMs) return
    const now = Date.now()
    for (const st of sessions.values()) {
      if (!st.turnStartedAt || st.isSubagent) continue
      if (now - st.turnStartedAt < cfg.heartbeatMs) continue
      if (now - st.lastHeartbeatAt < cfg.heartbeatMs) continue
      st.lastHeartbeatAt = now
      const lines = [
        `状态：处理中（已 ${fmtDuration(now - st.turnStartedAt)}）`,
        `已执行：${st.steps} 步，${st.toolCalls} 次工具调用${st.toolErrors ? `（失败 ${st.toolErrors}）` : ''}`,
      ]
      if (st.lastTool) lines.push(`最近动作：${clip(st.lastTool, 80)}`)
      if (cfg.includeSummary && st.lastText) lines.push(`最新输出：${clip(st.lastText, Math.min(160, cfg.maxSummaryChars))}`)
      enqueue({
        key: `heartbeat:${st.id}`,
        sessionId: st.id,
        title: notificationTitle(st, null, '进行中'),
        msg: lines.join('\n'),
        vars: {
          ...baseVars(st, null),
          status: '处理中',
          duration: st.turnStartedAt ? fmtDuration(now - st.turnStartedAt) : '',
          summary: cfg.includeSummary && st.lastText ? clip(st.lastText, Math.min(160, cfg.maxSummaryChars)) : '',
        },
        priority: 1,
        kind: 'heartbeat',
      })
    }
  }

  function notifyActivated() {
    if (!cfg.notifyOnActivate) return
    const now = Date.now()
    const state = readState()
    if (typeof state.lastActivateAt === 'number' && now - state.lastActivateAt < 10 * 60 * 1000) return
    writeState({ ...state, lastActivateAt: now })
    enqueue({
      key: 'activate',
      title: `${cfg.titlePrefix} · 通知已连接`,
      msg: `DeepSeek Harness 通知插件已启动。\n昵称：${cfg.nickname}\n之后每次任务完成、关键进度、目标状态和交付物都会推送到这里。`,
      priority: 3,
      kind: 'activate',
    })
  }

  /** Snapshot for the in-page indicator (Client half polls this). */
  function statusPayload(sessionId) {
    const sid = typeof sessionId === 'string' ? sessionId : ''
    return {
      version: 2,
      nickname: cfg.nickname,
      // 没有昵称就没有可用的推送目标，界面据此提示去配置。
      needsNickname: !cfg.nickname,
      // 回复通道状态：是否开启、通道是否真的建起来、有多少任务在等回复。
      // 注意 ready 与 enabled 分开报：配置开着但通道没建时，界面应能看出异常。
      reply: cfg.enableReply
        ? {
            enabled: true,
            ready: Boolean(replyChannelRef),
            allowRemoteApproval: cfg.allowRemoteApproval,
            tasks: replyChannelRef ? replyChannelRef.snapshot() : [],
          }
        : null,
      enabled: true,
      sessionId: sid || null,
      muted: sid ? isMuted(sid) : false,
      mutedCount: mutedSessions.size,
      dryRun: cfg.dryRun,
      queued: queue.length,
      sentOk: live.sentOk,
      sentFail: live.sentFail,
      lastPushAt: live.lastPushAt || null,
      lastKind: live.lastKind || null,
      lastTitle: live.lastTitle || null,
      lastOk: live.lastOk,
      lastStatus: live.lastStatus || null,
      lastError: live.lastError || null,
      backoffMs: Math.max(0, backoffUntil - Date.now()),
      startedAt: live.startedAt,
      now: Date.now(),
    }
  }

  /**
   * Publish the snapshot on the local Web server for the Client half.
   *
   * `webServer` is not guaranteed to be bound when a plugin applies: in a
   * profile with many plugins it can bind after this one, and a single
   * `ctx.get('webServer')` at apply time then returns `null`. The route is
   * never mounted, the Client half keeps polling a 404, and the composer dock
   * shows "MeoW 未连接" while pushes themselves still work. Mount lazily: try
   * now, retry when a service binds, and keep a bounded retry as a fallback for
   * hosts that never emit that event.
   */
  let statusRouteReady = false

  /** Mount the exact status route on a bound Web server (idempotent). */
  function mountStatusRoute(webServer) {
    if (statusRouteReady || disposed) return
    if (!webServer || typeof webServer.register !== 'function') return
    statusRouteReady = true

    const sendJson = (res, status, payload) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify(payload))
    }

    /** Read `?sessionId=` without trusting its shape. */
    const sessionIdOf = (req) => {
      try {
        const url = new URL(String(req && req.url ? req.url : '/'), 'http://127.0.0.1')
        const raw = url.searchParams.get('sessionId') || ''
        return raw.slice(0, 200)
      } catch {
        return ''
      }
    }

    /** Collect a request body with a hard size cap. */
    const readBody = (req) =>
      new Promise((resolve) => {
        let size = 0
        const chunks = []
        const done = () => resolve(Buffer.concat(chunks).toString('utf8'))
        req.on('data', (chunk) => {
          size += chunk.length
          if (size > 64 * 1024) {
            try {
              req.destroy()
            } catch {
              /* ignore */
            }
            done()
            return
          }
          chunks.push(chunk)
        })
        req.on('end', done)
        req.on('error', done)
      })

    /** Parse a JSON object body; returns null when malformed. */
    const parseJsonObject = (text) => {
      try {
        const value = JSON.parse(String(text || ''))
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null
      } catch {
        return null
      }
    }

    /** Field groups drive the settings overlay layout. */
    const FIELD_GROUPS = [
      {
        id: 'target',
        keys: ['apiBase', 'nickname', 'titlePrefix', 'category'],
        numbers: [],
        booleans: [],
      },
      {
        id: 'rate',
        keys: [
          'enabled',
          'minIntervalMs',
          'maxPerMinute',
          'maxPerHour',
          'maxPerDay',
          'heartbeatMs',
          'todoCooldownMs',
          'queueLimit',
        ],
        numbers: ['minIntervalMs', 'maxPerMinute', 'maxPerHour', 'maxPerDay', 'heartbeatMs', 'todoCooldownMs', 'queueLimit'],
        booleans: ['enabled'],
      },
      {
        id: 'format',
        keys: [
          'msgType',
          'htmlHeight',
          'includeSummary',
          'showCwd',
          'maxSummaryChars',
          'maxMessageChars',
          'notifyTurnEnd',
          'notifyTodoProgress',
          'notifyGoal',
          'notifyDeliverables',
          'notifyTeamTasks',
          'skipSubagents',
          'template',
        ],
        numbers: ['htmlHeight', 'maxSummaryChars', 'maxMessageChars'],
        booleans: [
          'includeSummary',
          'showCwd',
          'notifyTurnEnd',
          'notifyTodoProgress',
          'notifyGoal',
          'notifyDeliverables',
          'notifyTeamTasks',
          'skipSubagents',
        ],
      },
      {
        id: 'reply',
        keys: [
          'enableReply',
          'allowRemoteApproval',
          'confirmAfterTurn',
          'replyPollMs',
          'approvalWaitMs',
        ],
        numbers: ['replyPollMs', 'approvalWaitMs'],
        booleans: ['enableReply', 'allowRemoteApproval', 'confirmAfterTurn'],
      },
      {
        id: 'debug',
        keys: ['dryRun', 'notifyOnActivate'],
        numbers: [],
        booleans: ['dryRun', 'notifyOnActivate'],
      },
    ]

    /** Current values plus what the overlay needs to render controls. */
    const configPayload = () => ({
      values: {
        enabled: cfg.enabled,
        nickname: cfg.nickname,
        apiBase: cfg.apiBase,
        titlePrefix: cfg.titlePrefix,
        category: cfg.category,
        notifyOnActivate: cfg.notifyOnActivate,
        notifyTurnEnd: cfg.notifyTurnEnd,
        notifyTodoProgress: cfg.notifyTodoProgress,
        notifyGoal: cfg.notifyGoal,
        notifyDeliverables: cfg.notifyDeliverables,
        notifyTeamTasks: cfg.notifyTeamTasks,
        skipSubagents: cfg.skipSubagents,
        includeSummary: cfg.includeSummary,
        showCwd: cfg.showCwd,
        enableReply: cfg.enableReply,
        allowRemoteApproval: cfg.allowRemoteApproval,
        confirmAfterTurn: cfg.confirmAfterTurn,
        replyPollMs: cfg.replyPollMs,
        approvalWaitMs: cfg.approvalWaitMs,
        maxSummaryChars: cfg.maxSummaryChars,
        maxMessageChars: cfg.maxMessageChars,
        minIntervalMs: cfg.minIntervalMs,
        maxPerMinute: cfg.maxPerMinute,
        maxPerHour: cfg.maxPerHour,
        maxPerDay: cfg.maxPerDay,
        todoCooldownMs: cfg.todoCooldownMs,
        heartbeatMs: cfg.heartbeatMs,
        queueLimit: cfg.queueLimit,
        timeoutMs: cfg.timeoutMs,
        dryRun: cfg.dryRun,
        msgType: cfg.msgType,
        htmlHeight: cfg.htmlHeight,
        template: cfg.template,
      },
      groups: FIELD_GROUPS,
      logPath: cfg.logPath,
    })

    /**
     * Persist a subset of config through the config editor.
     *
     * Editing an ordinary field restarts the plugin, so the caller must tell
     * the user when a restart happened instead of claiming a live change.
     */
    const saveConfig = async (patch) => {
      const editable = new Set(FIELD_GROUPS.flatMap((g) => g.keys))
      const next = {}
      for (const [key, value] of Object.entries(patch)) {
        if (!editable.has(key)) continue
        next[key] = value
      }
      if (!Object.keys(next).length) return { ok: false, error: '没有可保存的字段' }
      const entry = ctx.fiber && ctx.fiber.entry
      const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : null
      if (!entry || !editor || typeof editor.edit !== 'function') {
        return { ok: false, error: '当前 profile 无法保存配置（缺少 configEditor）' }
      }
      try {
        await editor.edit(entry, (current) => ({ ...(current || {}), ...next }))
        // 立即同步到内存，让不需要重启的读取路径看到新值。
        Object.assign(cfg, normalizeConfig({ ...cfg, ...next }))
        return { ok: true, saved: Object.keys(next) }
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) }
      }
    }

    /**
     * 保存 MeoW Agent API Key。
     *
     * Key 只进凭据服务，永远不写进 profile 配置、日志或状态快照。
     * 传空字符串表示删除。
     */
    const saveAgentKey = async (raw) => {
      const value = String(raw || '').trim()
      const store = typeof ctx.get === 'function' ? ctx.get('credentials') : null
      if (!store || typeof store.modifyRecord !== 'function') {
        return { ok: false, error: '当前 profile 没有凭据服务，请用 MEOW_AGENT_API_KEY 环境变量' }
      }
      if (value && !isValidApiKey(value)) {
        return { ok: false, error: 'API Key 格式不对，应为 mw_ 开头、总长 25 位' }
      }
      try {
        if (!value) {
          if (typeof store.deleteRecord === 'function') await store.deleteRecord(CREDENTIAL_KEY)
          else await store.modifyRecord(CREDENTIAL_KEY, async () => undefined)
          return { ok: true, set: false }
        }
        await store.modifyRecord(CREDENTIAL_KEY, async () => ({ kind: 'grant', payload: { key: value } }))
        return { ok: true, set: true }
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) }
      }
    }

    /** 报告 Key 是否已配置，绝不返回值本身。 */
    const describeAgentKey = async () => {
      const envKey = typeof process.env.MEOW_AGENT_API_KEY === 'string' ? process.env.MEOW_AGENT_API_KEY.trim() : ''
      if (isValidApiKey(envKey)) return { configured: true, source: 'env' }
      const store = typeof ctx.get === 'function' ? ctx.get('credentials') : null
      if (store && typeof store.describeRecord === 'function') {
        try {
          const info = await store.describeRecord(CREDENTIAL_KEY)
          if (info && info.configured) return { configured: true, source: 'store' }
        } catch {
          /* ignore */
        }
      }
      return { configured: false, source: '' }
    }

    try {
      const disposeStatus = webServer.register({
        kind: 'exact',
        path: '/meow-notify/status',
        handler: (req, res) => {
          try {
            sendJson(res, 200, statusPayload(sessionIdOf(req)))
          } catch {
            try {
              res.destroy()
            } catch {
              /* ignore */
            }
          }
        },
      })

      // Per-conversation switch for the composer pill: GET with `sessionId`
      // (and optional `value=1|0`; without it the mute flag flips).
      const disposeToggle = webServer.register({
        kind: 'exact',
        path: '/meow-notify/toggle',
        handler: (req, res) => {
          try {
            if (req && req.method && req.method !== 'GET' && req.method !== 'POST') {
              sendJson(res, 405, { ok: false, error: 'use GET' })
              return
            }
            const sessionId = sessionIdOf(req)
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: 'missing sessionId' })
              return
            }
            let desired = null
            try {
              const url = new URL(String(req && req.url ? req.url : '/'), 'http://127.0.0.1')
              const raw = url.searchParams.get('value')
              if (raw === '1' || raw === 'true') desired = true
              else if (raw === '0' || raw === 'false') desired = false
            } catch {
              desired = null
            }
            setMuted(sessionId, desired === null ? !isMuted(sessionId) : desired)
            sendJson(res, 200, { ok: true, ...statusPayload(sessionId) })
          } catch (err) {
            try {
              sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
            } catch {
              /* ignore */
            }
          }
        },
      })

      // 设置界面：读取可编辑配置 + 字段元信息（不含敏感值）。
      const disposeConfig = webServer.register({
        kind: 'exact',
        path: '/meow-notify/config',
        handler: async (req, res) => {
          try {
            if (req && req.method === 'POST') {
              const raw = await readBody(req)
              const patch = parseJsonObject(raw)
              if (!patch) {
                sendJson(res, 400, { ok: false, error: 'invalid JSON body' })
                return
              }
              const outcome = await saveConfig(patch)
              // API Key 单独处理：写凭据服务，不写配置，也不回显。
              if (patch && typeof patch.agentApiKey === 'string') {
                const saved = await saveAgentKey(patch.agentApiKey)
                if (!saved.ok) {
                  sendJson(res, 400, { ...outcome, keyError: saved.error, config: configPayload().values })
                  return
                }
                outcome.keySaved = saved.set
              }
              sendJson(res, outcome.ok ? 200 : 400, { ...outcome, config: configPayload().values })
              return
            }
            sendJson(res, 200, {
              ok: true,
              ...configPayload(),
              defaults: DEFAULTS,
              templateFields: TEMPLATE_HELP,
              agentKey: await describeAgentKey(),
            })

          } catch (err) {
            try {
              sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
            } catch {
              /* ignore */
            }
          }
        },
      })

      // 发送一条测试推送，直接回显 MeoW 的响应码。
      const disposeTest = webServer.register({
        kind: 'exact',
        path: '/meow-notify/test',
        handler: async (req, res) => {
          try {
            if (req && req.method && req.method !== 'POST' && req.method !== 'GET') {
              sendJson(res, 405, { ok: false, error: 'use POST' })
              return
            }
            const title = `${cfg.titlePrefix} 测试`
            const msg = [
              '这是一条来自 DSH 的测试推送。',
              `昵称：${cfg.nickname}`,
              `格式：${cfg.msgType === 'html' ? 'HTML' : '纯文本'}${cfg.category ? ` · 分类 ${cfg.category}` : ''}`,
              `时间：${new Date().toLocaleString('zh-CN')}`,
            ].join('\n')
            const finalMsg = cfg.msgType === 'html' ? toHtmlMessage(msg) : msg
            if (cfg.dryRun) {
              sendJson(res, 200, { ok: true, dryRun: true, title, msg: finalMsg })
              return
            }
            const result = await postMeow(cfg, title, finalMsg)
            log({ kind: 'test', title, msg: finalMsg, result })
            sendJson(res, 200, { ok: Boolean(result.ok), result, title, msg: finalMsg })
          } catch (err) {
            try {
              sendJson(res, 500, { ok: false, error: String((err && err.message) || err) })
            } catch {
              /* ignore */
            }
          }
        },
      })

      ctx.effect(
        () => () => {
          try {
            disposeStatus()
          } catch {
            /* ignore */
          }
          try {
            disposeToggle()
          } catch {
            /* ignore */
          }
          try {
            disposeConfig()
          } catch {
            /* ignore */
          }
          try {
            disposeTest()
          } catch {
            /* ignore */
          }
        },
        'meow-notify status route',
      )
    } catch (err) {
      statusRouteReady = false
      log({ kind: 'handler-error', error: `status route: ${String((err && err.message) || err)}` })
    }
  }

  /** Try to mount now; callers retry later when the service is still missing. */
  function registerStatusRoute() {
    if (statusRouteReady || disposed) return
    try {
      mountStatusRoute(typeof ctx.get === 'function' ? ctx.get('webServer') : null)
    } catch {
      /* ignore */
    }
    if (statusRouteReady || disposed) return
    // Some hosts expose the service only through an injected child context.
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['webServer'], (sub) => {
          mountStatusRoute(sub && sub.webServer ? sub.webServer : null)
        })
      }
    } catch {
      /* ignore */
    }
  }

  registerStatusRoute()
  if (!statusRouteReady) {
    try {
      if (typeof ctx.on === 'function') {
        ctx.on('internal/service', (name) => {
          if (name === 'webServer' || name === 'httpServer') registerStatusRoute()
        })
      }
    } catch {
      /* ignore */
    }
    // Fallback for hosts that bind the service without an announcement.
    let routeTries = 0
    ctx.effect(() => {
      const timer = setInterval(() => {
        routeTries += 1
        registerStatusRoute()
        if (statusRouteReady || disposed || routeTries >= 40) clearInterval(timer)
      }, 1500)
      if (timer.unref) timer.unref()
      return () => clearInterval(timer)
    }, 'meow-notify status route retry')
  }

  ctx.effect(() => {
    const timer = setInterval(tickHeartbeat, 30000)
    if (timer.unref) timer.unref()
    return () => {
      disposed = true
      clearInterval(timer)
      for (const req of reqs) {
        try {
          req.destroy(new Error('plugin disposed'))
        } catch {
          /* ignore */
        }
      }
      reqs.clear()
      queue.length = 0
    }
  }, 'meow-notify lifecycle')

  ctx.on('session/event', onSessionEvent)
  notifyActivated()
  setupReplyChannel()

  /* ------------------------------------------------------------------ */
  /* 回复通道：可回复通知 + 拉取回复 + 回注原会话                          */
  /* ------------------------------------------------------------------ */

  function setupReplyChannel() {
    if (!cfg.enableReply) return

    const channel = createReplyChannel({
      log,
      // 凭据优先取 credentials 记录，缺失时由 reply.js 回退到环境变量。
      readCredential: async () => {
        const store = typeof ctx.get === 'function' ? ctx.get('credentials') : null
        if (!store || typeof store.resolveRecord !== 'function') return null
        try {
          const record = await store.resolveRecord(CREDENTIAL_KEY)
          if (record && typeof record === 'object' && record.payload) return record.payload
          if (record && typeof record === 'object' && typeof record.key === 'string') return record
        } catch {
          /* 记录不存在或不可读 */
        }
        return null
      },
      // 会话仍打开时返回 live agent，否则 null（回复直接放弃）。
      resolveAgent: async (sessionId) => {
        if (!sessionId) return null
        try {
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : null
          if (agents && typeof agents.get === 'function') {
            const agent = agents.get(sessionId)
            if (agent && typeof agent.inject === 'function') return agent
          }
        } catch {
          /* ignore */
        }
        return null
      },
      onReply: async ({ task, message, agent }) => {
        await applyReply(task, message, agent)
      },
    })

    channel.configure({
      enabled: true,
      pollMs: cfg.replyPollMs,
      timeoutMs: cfg.timeoutMs,
      titlePrefix: cfg.titlePrefix,
      category: cfg.category || 'Agent通知',
    })

    replyChannelRef = channel

    // 补建出来的通道不再挂 ctx.effect：它是在 apply 之后才创建的，effect
    // 的作用域已经结束，挂上去不会被执行。统一由 apply 里的 lifecycle
    // cleanup 销毁 replyChannelRef，这里只要不重复注册即可。
    if (!replyChannelRegistered) {
      replyChannelRegistered = true
      ctx.effect(
        () => () => {
          try {
            channel.dispose()
          } catch {
            /* ignore */
          }
          if (replyChannelRef === channel) replyChannelRef = null
        },
        'meow-notify reply channel',
      )
    }

    // 权限审批：waterfall 监听，只在明确开启且收到「允许」时才认领决定。
    // 用 ctx.effect 注册，通道被 dispose 后监听随插件一起撤掉，避免补建时重复注册。
    if (cfg.allowRemoteApproval) {
      ctx.effect(
        () => ctx.on('approval/request', (req, next) => handleApprovalRequest(channel, req, next)),
        'meow-notify approval relay',
      )
    }
  }

  /**
   * 取回复通道，必要时补建。
   *
   * 配置可能在 apply 之后才被打开（设置面板、手改 Profile 配置），而
   * setupReplyChannel 只跑一次，不补建就会一直拿到 null、静默不发确认。
   */
  function ensureReplyChannel() {
    if (replyChannelRef) return replyChannelRef
    if (!cfg.enableReply) return null
    try {
      setupReplyChannel()
    } catch (err) {
      log({ kind: 'reply-setup-error', error: String((err && err.message) || err) })
    }
    return replyChannelRef
  }

  /** 每轮完成后的「是否继续」确认。 */
  async function requestContinueConfirmation(st, session) {
    const channel = ensureReplyChannel()
    if (!channel) {
      log({ kind: 'reply-confirm-skipped', reason: cfg.enableReply ? 'no-channel' : 'reply-disabled' })
      return
    }
    try {
      const taskId = newTaskId()
      const summary = cfg.includeSummary && st.lastText ? clip(st.lastText, cfg.maxSummaryChars) : ''
      const message = [`会话：${titleOf(st, session)}`, '本轮已完成。要继续安排新任务吗？', summary ? `摘要：${summary}` : '']
        .filter(Boolean)
        .join('\n')
      await channel.notify({
        taskId,
        title: `${cfg.titlePrefix} 已完成 · ${titleOf(st, session)}`,
        message,
        options: [
          { id: 'continue', label: '继续安排新任务' },
          { id: 'stop', label: '到此为止' },
        ],
        sessionId: st.id,
        kind: REPLY_KIND.TURN_END,
      })
    } catch (err) {
      log({ kind: 'reply-confirm-error', error: String((err && err.message) || err) })
    }
  }

  /** ask_user_question 出现时，把问题做成可回复通知。 */
  async function requestQuestionReply(st, session, data) {
    const channel = replyChannelRef
    if (!channel) return
    try {
      const args = data && typeof data.arguments === 'object' && data.arguments ? data.arguments : {}
      const items = Array.isArray(args.questions) ? args.questions : []
      if (!items.length) return
      const first = items[0] || {}
      const options = Array.isArray(first.options) ? first.options.slice(0, 8) : []
      if (!options.length) return
      const taskId = newTaskId()
      const choices = options.map((opt, index) => ({
        id: String.fromCharCode(97 + index),
        label: clip(typeof opt.label === 'string' ? opt.label : `选项 ${index + 1}`, 80),
      }))
      const body = [
        `会话：${titleOf(st, session)}`,
        typeof first.question === 'string' ? clip(first.question, 300) : 'Agent 需要你做一个选择。',
        typeof first.detail === 'string' && first.detail ? clip(first.detail, 300) : '',
      ]
        .filter(Boolean)
        .join('\n')
      await channel.notify({
        taskId,
        title: `${cfg.titlePrefix} 需要选择 · ${titleOf(st, session)}`,
        message: body,
        options: choices,
        sessionId: st.id,
        kind: REPLY_KIND.QUESTION,
        questionId: typeof first.id === 'string' ? first.id : undefined,
      })
    } catch (err) {
      log({ kind: 'reply-question-error', error: String((err && err.message) || err) })
    }
  }

  /** 把一条回复投递进原会话。 */
  async function applyReply(task, message, agent) {
    const text = typeof message.text === 'string' ? message.text : ''
    const lines = [`收到 MeoW 回复（${task.kind}）`]
    if (Array.isArray(message.selectedOptionIds) && message.selectedOptionIds.length) {
      const labels = message.selectedOptionIds.map((id) => {
        const hit = (task.options || []).find((o) => o.id === id)
        return hit ? `${hit.id}: ${hit.label}` : id
      })
      lines.push(`选择：${labels.join('、')}`)
    }
    if (text && !message.questionId) lines.push(text)
    else if (typeof message.text === 'string' && message.questionId) lines.push(`补充：${message.text}`)

    // 需要选择的问题：优先用 userQuestions 作答；仅 continued 状态可作答。
    if (task.kind === REPLY_KIND.QUESTION && task.questionId) {
      const answered = tryAnswerQuestion(agent, task, message)
      if (answered) {
        lines.push('已在 DSH 中作答。')
      } else {
        lines.push('该问题仍在网页等待，请回到 DSH 界面完成选择。')
      }
    }

    try {
      agent.inject({
        role: 'user',
        content: `[MeoW] ${lines.join('\n')}`,
      })
    } catch (err) {
      log({ kind: 'reply-inject-error', error: String((err && err.message) || err) })
    }
  }

  /**
   * 尝试为 continued 状态的问题作答。
   *
   * `userQuestions.answer()` 只接受继续态的问题；问题的原始 callId 需要与
   * 我们记录的 questionId 对应，因此这里按 pending 列表查找匹配项。
   */
  function tryAnswerQuestion(agent, task, message) {
    try {
      const questions = typeof ctx.get === 'function' ? ctx.get('userQuestions') : null
      if (!questions || typeof questions.answer !== 'function') return false
      const projection = questions.pendingQuestions?.(agent)
      if (!Array.isArray(projection) || !projection.length) return false
      const target = projection.find((q) => q.state === 'continued')
      if (!target) return false
      const answers = target.questions.map((q) => ({
        id: q.id,
        selected:
          Array.isArray(message.selectedOptionIds) && message.selectedOptionIds.length
            ? message.selectedOptionIds.map((id) => {
                const hit = (task.options || []).find((o) => o.id === id)
                return hit ? hit.label : id
              })
            : [],
        custom: typeof message.text === 'string' ? message.text : '',
      }))
      return questions.answer(agent, target.callId, { answers }) === true
    } catch (err) {
      log({ kind: 'reply-answer-error', error: String((err && err.message) || err) })
      return false
    }
  }

  /**
   * 权限审批请求。
   *
   * 关键安全语义：不返回 outcome 就调用 next()，把决定权交回网页流程。
   * 只有在 allowRemoteApproval 开启、且等待窗口内收到明确的「允许」回复时，
   * 才返回 allowed-once；超时或收到拒绝则一律交出决定权。
   */
  async function handleApprovalRequest(channel, req, next) {
    if (!cfg.enabled || !cfg.allowRemoteApproval) return next()
    let approved = false
    try {
      const taskId = newTaskId()
      const toolName = req && typeof req.toolName === 'string' ? req.toolName : '未知工具'
      const reason = req && typeof req.reason === 'string' ? req.reason : ''
      const display = req && req.displayReason && typeof req.displayReason === 'object' ? req.displayReason : null
      const detail = display ? display.zh || display.en || reason : reason
      const res = await channel.notify({
        taskId,
        title: `${cfg.titlePrefix} 需要授权 · ${toolName}`,
        message: [detail || '有操作需要你的授权。', `工具：${toolName}`].join('\n'),
        options: [
          { id: 'allow', label: '允许' },
          { id: 'deny', label: '拒绝' },
        ],
        sessionId: '',
        kind: REPLY_KIND.APPROVAL,
      })
      if (res.result !== 'reply_enabled') {
        channel.close(taskId)
        return next()
      }
      // 在等待窗口内轮询这一条任务，别的触发点走常规节拍器。
      const deadline = Date.now() + cfg.approvalWaitMs
      while (Date.now() < deadline) {
        await sleep(Math.min(2000, Math.max(250, deadline - Date.now())))
        const pulled = await channel.pull(taskId)
        if (pulled.result === 'message') {
          const picked = Array.isArray(pulled.selectedOptionIds) ? pulled.selectedOptionIds : []
          // 严格单选：允许多选时「允许」和「拒绝」同时被勾选会误判为批准，
          // 因此只有恰好选中 allow 一个才算批准，其余一律按拒绝处理。
          approved = picked.length === 1 && picked[0] === 'allow'
          await channel.close(taskId)
          break
        }
        if (pulled.result === 'closed' || pulled.result === 'unauthorized' || pulled.result === 'forbidden') break
      }
    } catch (err) {
      log({ kind: 'reply-approval-error', error: String((err && err.message) || err) })
      approved = false
    }
    return approved ? 'allowed-once' : next()
  }
}
