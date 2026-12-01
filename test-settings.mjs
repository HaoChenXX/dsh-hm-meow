// Smoke test for the meow-push settings overlay: config routes + template rendering.
import http from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'meow-settings-'))
const logPath = join(dir, 'outbox.jsonl')

const routes = new Map()
const webServer = {
  register(route) {
    routes.set(route.path, route.handler)
    return () => routes.delete(route.path)
  },
}

const handlers = new Map()
const savedConfigs = []
const ctx = {
  effect() {},
  on(name, fn) {
    handlers.set(name, fn)
  },
  inject() {},
  get(name) {
    if (name === 'webServer') return webServer
    if (name === 'configEditor') {
      return {
        async edit(entry, updater) {
          const next = updater({ nickname: 'old', minIntervalMs: 3000 })
          savedConfigs.push(next)
          return next
        },
      }
    }
    return null
  },
  fiber: { entry: { id: 'meow-push' } },
}

const mod = await import(pathToFileURL(join(here, 'index.js')).href)
mod.apply(ctx, {
  enabled: true,
  nickname: 'test',
  logPath,
  dryRun: true,
  heartbeatMs: 0,
  notifyOnActivate: false,
})

/** Call a registered route and parse the JSON body. */
async function call(path, url, method = 'GET', body) {
  const handler = routes.get(path)
  if (!handler) throw new Error(`route not mounted: ${path}`)
  let out = ''
  const req = {
    url,
    method,
    on(event, fn) {
      if (event === 'data' && body !== undefined) fn(Buffer.from(body))
      if (event === 'end') fn()
    },
    destroy() {},
  }
  const res = {
    writeHead() {},
    end(chunk) {
      out = String(chunk || '')
    },
    destroy() {},
  }
  await handler(req, res)
  return out ? JSON.parse(out) : null
}

const results = []
const check = (name, cond, extra) => results.push({ name, ok: Boolean(cond), extra })

check('config route mounted', routes.has('/meow-notify/config'))
check('test route mounted', routes.has('/meow-notify/test'))

const cfg = await call('/meow-notify/config', '/meow-notify/config')
check('config returns values', cfg && cfg.ok === true && typeof cfg.values === 'object', cfg && cfg.values && cfg.values.nickname)
check('config exposes groups', cfg && Array.isArray(cfg.groups) && cfg.groups.length === 5, cfg && cfg.groups && cfg.groups.length)
check('config exposes template fields', cfg && cfg.templateFields && cfg.templateFields.status, cfg && Object.keys(cfg.templateFields || {}))
check('new format fields present', cfg && cfg.values.msgType === 'text' && 'template' in cfg.values && 'category' in cfg.values, cfg && cfg.values && cfg.values.msgType)

const saved = await call('/meow-notify/config', '/meow-notify/config', 'POST', JSON.stringify({ minIntervalMs: 5000, msgType: 'html' }))
check('config saves through editor', saved && saved.ok === true, saved)
check('config save reaches editor', savedConfigs.length === 1 && savedConfigs[0].minIntervalMs === 5000, savedConfigs[0] && savedConfigs[0].minIntervalMs)
check('config save keeps other keys', savedConfigs[0] && savedConfigs[0].nickname === 'old', savedConfigs[0] && savedConfigs[0].nickname)

const bad = await call('/meow-notify/config', '/meow-notify/config', 'POST', 'not json')
check('malformed body rejected', bad && bad.ok === false, bad && bad.error)

const unknown = await call('/meow-notify/config', '/meow-notify/config', 'POST', JSON.stringify({ notAField: 1 }))
check('unknown fields rejected', unknown && unknown.ok === false, unknown && unknown.error)

const test = await call('/meow-notify/test', '/meow-notify/test', 'POST')
check('test push runs in dryRun', test && test.ok === true && test.dryRun === true, test && test.result)

// Template rendering: the plugin is in dryRun, so every push lands in the log.
const onEvent = handlers.get('session/event')
const session = { id: 'tpl', header: { cwd: 'C:/work/tpl' } }
const readLog = async () => {
  const { readFile } = await import('node:fs/promises')
  try {
    return (await readFile(logPath, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

// Re-apply with a template to verify placeholder substitution.
const ctx2 = { ...ctx, fiber: { entry: { id: 'meow-push-2' } } }
const tplDir = mkdtempSync(join(tmpdir(), 'meow-tpl-'))
const tplLog = join(tplDir, 'outbox.jsonl')
mod.apply(ctx2, {
  enabled: true,
  nickname: 'test',
  logPath: tplLog,
  dryRun: true,
  heartbeatMs: 0,
  notifyOnActivate: false,
  template: '{status}\n耗时 {duration}\n会话 {session}\n未知 {nope}',
})
const onEvent2 = handlers.get('session/event')
onEvent2(session, { type: 'turn/start', time: Date.now(), data: { turn: 2 } })
onEvent2(session, { type: 'turn/end', time: Date.now(), data: { turn: 2, reason: { kind: 'completed' } } })
await new Promise((r) => setTimeout(r, 200))

const { readFile } = await import('node:fs/promises')
let tplLines = []
try {
  tplLines = (await readFile(tplLog, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
} catch {
  tplLines = []
}
const tplMsg = tplLines.length ? tplLines[tplLines.length - 1].msg : ''
check('template renders status', tplMsg.includes('已完成'), tplMsg)
check('template keeps unknown placeholder', tplMsg.includes('{nope}'), tplMsg)
check('template drops empty lines', !/\n\s*\n/.test(tplMsg), JSON.stringify(tplMsg))

// 未配置昵称时不得发出请求，且状态快照须标记 needsNickname。
const noNickCtx = {
  effect() {},
  on(n, f) { handlers.set(n, f) },
  inject() {},
  get(n) {
    return n === 'webServer' ? { register(r) { routes.set(r.path, r.handler); return () => {} } } : null
  },
  fiber: { entry: {} },
}
const noNickDir = mkdtempSync(join(tmpdir(), 'meow-nonick-'))
let requestCount = 0
const realRequest = http.request
http.request = (...args) => { requestCount += 1; return realRequest.apply(http, args) }
mod.apply(noNickCtx, { nickname: '', logPath: join(noNickDir, 'outbox.jsonl'), dryRun: false, notifyOnActivate: false, heartbeatMs: 0 })
const status = await call('/meow-notify/status', '/meow-notify/status?sessionId=abc')
check('empty nickname marks needsNickname', status && status.needsNickname === true, status && status.needsNickname)
const onEvent3 = handlers.get('session/event')
onEvent3({ id: 'noNick', header: { cwd: 'C:/work/x' } }, { type: 'turn/end', time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } })
await new Promise((r) => setTimeout(r, 250))
check('empty nickname sends no request', requestCount === 0, requestCount)
http.request = realRequest

const failed = results.filter((r) => !r.ok)
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + JSON.stringify(r.extra)}`)
}
console.log(failed.length ? `\n${failed.length} FAILED` : '\nALL PASS')
process.exit(failed.length ? 1 : 0)
