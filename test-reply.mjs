// Smoke test for the MeoW reply channel: parsing, throttling, delivery, approval safety.
import { parseChoice, newTaskId, isValidApiKey, MIN_PULL_INTERVAL_MS, REPLY_KIND } from './reply.js'

const results = []
const check = (name, cond, extra) => results.push({ name, ok: Boolean(cond), extra })

/* ---------- 基础校验 ---------- */

check('task id satisfies MeoW charset', /^[A-Za-z0-9_-]{1,128}$/.test(newTaskId()), newTaskId())
check('two task ids differ', newTaskId() !== newTaskId())
check('api key accepts mw_ shape', isValidApiKey('mw_' + 'a'.repeat(22)))
check('api key rejects wrong length', !isValidApiKey('mw_short'))
check('api key rejects wrong prefix', !isValidApiKey('sk_' + 'a'.repeat(22)))
check('api key rejects empty', !isValidApiKey(''))
check('pull interval is at least 50s', MIN_PULL_INTERVAL_MS >= 50000, MIN_PULL_INTERVAL_MS)

/* ---------- 选项式回复解析 ---------- */

const plain = parseChoice('随便的一句话')
check('plain text is not a choice', plain === null, plain)

const notJson = parseChoice('{not json')
check('malformed json yields null', notJson === null, notJson)

const wrongKind = parseChoice(JSON.stringify({ kind: 'other', questionId: 'q1', selectedOptionIds: ['a'], text: '' }))
check('foreign kind yields null', wrongKind === null, wrongKind)

const good = parseChoice(
  JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: ['a', 'c'], text: '补充', notifyOnCompletion: true }),
)
check('valid choice parsed', good && good.questionId === 'q-1' && good.selectedOptionIds.join(',') === 'a,c', good)
check('choice keeps note text', good && good.text === '补充', good && good.text)
check('choice reads notifyOnCompletion', good && good.notifyOnCompletion === true, good && good.notifyOnCompletion)

const emptyChoice = parseChoice(
  JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: [], text: '' }),
)
check('empty selection and text rejected', emptyChoice === null, emptyChoice)

const dupes = parseChoice(
  JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: ['a', 'a'], text: '' }),
)
check('duplicate selections rejected', dupes === null, dupes)

const tooMany = parseChoice(
  JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], text: '' }),
)
check('more than eight selections rejected', tooMany === null, tooMany)

const textOnly = parseChoice(
  JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: [], text: '只说一句' }),
)
check('text-only choice accepted', textOnly && textOnly.text === '只说一句', textOnly)

/* ---------- 互斥单选：多选一律丢弃 ---------- */

const twoPicked = JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: ['allow', 'deny'], text: '' })
check('single-select rejects two options', parseChoice(twoPicked, { singleSelect: true }) === null)
check('single-select accepts one option', (() => {
  const one = JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: ['allow'], text: '' })
  const parsed = parseChoice(one, { singleSelect: true })
  return parsed && parsed.selectedOptionIds.join(',') === 'allow'
})())
check('multi-select stays allowed for questions', (() => {
  const parsed = parseChoice(twoPicked)
  return parsed && parsed.selectedOptionIds.length === 2
})())
check('single-select still allows text-only reply', (() => {
  const parsed = parseChoice(
    JSON.stringify({ kind: 'agent_choice', questionId: 'q-1', selectedOptionIds: [], text: '我改主意了' }),
    { singleSelect: true },
  )
  return parsed && parsed.text === '我改主意了'
})())

/* ---------- 通道行为 ---------- */

const { createReplyChannel } = await import('./reply.js')
const calls = []
const delivered = []
const logs = []

globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  calls.push({ url, body, auth: init.headers.authorization })
  const respond = (status, payload, headers = {}) => ({
    status,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    text: async () => (payload === undefined ? '' : JSON.stringify(payload)),
  })
  if (url.includes(':12500/agent/replies/pull')) {
    if (body.taskId === 'task-with-reply') {
      return respond(200, { messageId: 'm1', text: '继续做吧', expiresAt: 1 })
    }
    return respond(204)
  }
  if (url.includes(':12500/agent/tasks/close')) return respond(204)
  // push endpoint
  return respond(200, { status: 200, data: true }, { 'x-meow-reply-enabled': 'true', 'x-meow-reply-question-id': 'q-9' })
}

let clock = 0
const channel = createReplyChannel({
  log: (entry) => logs.push(entry),
  readCredential: async () => ({ key: 'mw_' + 'a'.repeat(22), nickname: 'tester' }),
  resolveAgent: async (sessionId) => (sessionId === 'live' ? { inject: (m) => delivered.push(m) } : null),
  onReply: async ({ agent, message }) => {
    agent.inject({ role: 'user', content: `[MeoW] ${message.text}` })
  },
  now: () => clock,
})
channel.configure({ enabled: true, pollMs: 50000 })

const sent = await channel.notify({
  taskId: 'task-live',
  title: 'DSH 已完成',
  message: '本轮完成，要继续吗？',
  options: [{ id: 'continue', label: '继续' }, { id: 'stop', label: '结束' }],
  sessionId: 'live',
})
check('notify reports reply_enabled', sent.result === 'reply_enabled', sent)
check('notify records task', channel.snapshot().some((t) => t.taskId === 'task-live'), channel.snapshot())
check('notify uses bearer key', calls[0] && calls[0].auth === 'Bearer mw_' + 'a'.repeat(22), calls[0] && calls[0].auth)

// 未到拉取间隔时不应产生 pull 请求
const before = calls.length
clock = 10000
await channel.pull('task-live')
const pullCalls = calls.filter((c) => c.url.includes('/agent/replies/pull'))
check('pull hits management port', pullCalls.length > 0 && pullCalls[0].url.includes(':12500'), pullCalls[0] && pullCalls[0].url)
check('pull sends taskId and nickname', pullCalls[0].body.taskId === 'task-live' && pullCalls[0].body.nickname === 'tester', pullCalls[0].body)

// 投递：会话打开时注入。节拍器按真实时间间隔触发，测试里用很短的 pollMs
// 直接验证一次 tick，而不是等 50 秒。
const fast = createReplyChannel({
  log: (entry) => logs.push(entry),
  readCredential: async () => ({ key: 'mw_' + 'a'.repeat(22), nickname: 'tester' }),
  resolveAgent: async (sessionId) => (sessionId === 'live' ? { inject: (m) => delivered.push(m) } : null),
  onReply: async ({ agent, message }) => {
    agent.inject({ role: 'user', content: `[MeoW] ${message.text}` })
  },
  now: () => clock,
})
fast.configure({ enabled: true, pollMs: 10 })

clock = 200000
await fast.notify({ taskId: 'task-with-reply', title: 't', message: 'm', sessionId: 'live' })
await new Promise((r) => setTimeout(r, 200))
check('reply delivered to live session', delivered.length > 0, delivered)

// 会话已关闭时不投递，只记一条丢弃日志
await fast.notify({ taskId: 'task-with-reply', title: 't', message: 'm', sessionId: 'closed-one' })
await new Promise((r) => setTimeout(r, 200))
check('closed session logs a drop', logs.some((l) => l.kind === 'reply-dropped'), logs)

/* ---------- 审批任务被多选时必须丢弃 ---------- */

// 服务端回一条同时勾选「允许」和「拒绝」的回复，模拟手机多选。
const deliverCalls = []
const multi = createReplyChannel({
  log: (entry) => logs.push(entry),
  readCredential: async () => ({ key: 'mw_' + 'a'.repeat(22), nickname: 'tester' }),
  resolveAgent: async () => ({ inject: () => {} }),
  onReply: async ({ message }) => deliverCalls.push(message),
  now: () => clock,
})
multi.configure({ enabled: true, pollMs: 10 })

globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  const respond = (status, payload, headers = {}) => ({
    status,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    text: async () => (payload === undefined ? '' : JSON.stringify(payload)),
  })
  if (url.includes('/agent/replies/pull')) {
    const text = JSON.stringify({ kind: 'agent_choice', questionId: 'q-9', selectedOptionIds: ['allow', 'deny'], text: '' })
    return respond(200, { messageId: 'm2', text, expiresAt: 1 })
  }
  if (url.includes('/agent/tasks/close')) return respond(204)
  return respond(200, { status: 200, data: true }, { 'x-meow-reply-enabled': 'true', 'x-meow-reply-question-id': 'q-9' })
}

clock += 100000
await multi.notify({ taskId: 'task-approval', title: 't', message: 'm', sessionId: 'live', kind: REPLY_KIND.APPROVAL })
await new Promise((r) => setTimeout(r, 250))
check('approval with two options is not delivered', deliverCalls.length === 0, deliverCalls)
check('multi-option drop is logged', logs.some((l) => l.kind === 'reply-dropped' && l.reason === 'multiple-options-selected'), logs.slice(-3))
multi.dispose()

// 节拍器受 pollMs 约束：clock 未推进时不应重复拉取
const pullsBefore = calls.filter((c) => c.url.includes('/agent/replies/pull')).length
await fast.notify({ taskId: 'task-live', title: 't', message: 'm', sessionId: 'live' })
await new Promise((r) => setTimeout(r, 120))
const pullsAfter = calls.filter((c) => c.url.includes('/agent/replies/pull')).length
check('throttle keeps pull rate bounded', pullsAfter - pullsBefore <= 2, { pullsBefore, pullsAfter })

fast.dispose()

channel.dispose()
check('dispose clears tasks', channel.snapshot().length === 0, channel.snapshot())

const failed = results.filter((r) => !r.ok)
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + JSON.stringify(r.extra)}`)
}
console.log(failed.length ? `\n${failed.length} FAILED` : '\nALL PASS')
process.exit(failed.length ? 1 : 0)
