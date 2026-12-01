// Smoke test for the meow-push per-conversation mute switch.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'meow-test-'))
const logPath = join(dir, 'outbox.jsonl')

const routes = new Map()
const webServer = {
  register(route) {
    routes.set(route.path, route.handler)
    return () => routes.delete(route.path)
  },
}

const handlers = new Map()
const ctx = {
  effect() {},
  on(name, fn) {
    handlers.set(name, fn)
  },
  get(name) {
    return name === 'webServer' ? webServer : null
  },
  inject() {},
}

const mod = await import(pathToFileURL(join(here, 'index.js')).href)
mod.apply(ctx, { enabled: true, nickname: 'test', logPath, dryRun: true, heartbeatMs: 0, notifyOnActivate: false })

function call(path, url, method = 'GET') {
  const handler = routes.get(path)
  if (!handler) throw new Error(`route not mounted: ${path}`)
  let body = ''
  const res = {
    writeHead() {},
    end(chunk) {
      body = String(chunk || '')
    },
    destroy() {},
  }
  handler({ url, method }, res)
  return body ? JSON.parse(body) : null
}

const results = []
const check = (name, cond, extra) => {
  results.push({ name, ok: Boolean(cond), extra })
}

check('status+toggle routes mounted', routes.has('/meow-notify/status') && routes.has('/meow-notify/toggle'))

let st = call('/meow-notify/status', '/meow-notify/status?sessionId=abc')
check('starts unmuted', st && st.muted === false && st.sessionId === 'abc', st && st.muted)

let tg = call('/meow-notify/toggle', '/meow-notify/toggle?sessionId=abc&value=1')
check('toggle mutes', tg && tg.ok === true && tg.muted === true, tg)

st = call('/meow-notify/status', '/meow-notify/status?sessionId=abc')
check('status reflects mute', st && st.muted === true, st)
st = call('/meow-notify/status', '/meow-notify/status?sessionId=other')
check('other session unaffected', st && st.muted === false, st)

// Event for a muted session must not enqueue; the same event for another session must.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const onEvent = handlers.get('session/event')
const session = { id: 'abc', header: { cwd: 'C:/work/abc' } }
const before = call('/meow-notify/status', '/meow-notify/status?sessionId=abc').sentOk
onEvent(session, { type: 'turn/end', time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } })
await sleep(80)
st = call('/meow-notify/status', '/meow-notify/status?sessionId=abc')
check('muted session produces no push', st && st.sentOk === before && st.queued === 0, { before, now: st && st.sentOk, queued: st && st.queued })

onEvent({ id: 'other', header: { cwd: 'C:/work/other' } }, { type: 'turn/end', time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } })
await sleep(120)
st = call('/meow-notify/status', '/meow-notify/status?sessionId=other')
check('unmuted session pushes', st && st.sentOk > before, { before, now: st && st.sentOk, kind: st && st.lastKind })

// Toggling back off via explicit value 0.
tg = call('/meow-notify/toggle', '/meow-notify/toggle?sessionId=abc&value=0')
check('explicit unmute', tg && tg.muted === false, tg)

// Flip without value (idempotent target is what the client sends, but the API may flip).
tg = call('/meow-notify/toggle', '/meow-notify/toggle?sessionId=abc')
check('flip without value mutes', tg && tg.muted === true, tg)

const missing = call('/meow-notify/toggle', '/meow-notify/toggle')
check('missing sessionId rejected', missing && missing.ok === false, missing)

const bad = (() => {
  const handler = routes.get('/meow-notify/toggle')
  let body = ''
  handler({ url: '/meow-notify/toggle?sessionId=abc', method: 'DELETE' }, { writeHead() {}, end(c) { body = c }, destroy() {} })
  return JSON.parse(body)
})()
check('non-GET rejected', bad && bad.ok === false, bad)

const failed = results.filter((r) => !r.ok)
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  -> ' + JSON.stringify(r.extra)}`)
console.log(failed.length ? `\n${failed.length} FAILED` : '\nALL PASS')
process.exit(failed.length ? 1 : 0)
