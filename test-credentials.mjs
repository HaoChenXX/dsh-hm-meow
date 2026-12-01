/**
 * 凭据读取与键格式回归测试。
 *
 * 两处曾经出过错，都在这里锁死：
 * 1. 键格式——裸键 `meow-agent` 会让 credentials 服务在启动加载时抛错，
 *    整个桌面端起不来。
 * 2. 读方法——provider 只提供 `readRecord`，早先调不存在的 `resolveRecord`
 *    被 typeof 守卫挡掉后恒返回 null，库里的 Key 永远读不到。
 */

import { CREDENTIAL_KEY, readCredentialFrom } from './credential.js'

let passed = 0
let failed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`PASS  ${name}`)
  } else {
    failed++
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

async function checkAsync(name, fn) {
  try {
    const result = await fn()
    check(name, result === true, result === true ? '' : String(result))
  } catch (err) {
    check(name, false, String((err && err.message) || err))
  }
}

/** 复刻 credentials-local 的 parseCredentialKey 判定。 */
const SEGMENT = /^[a-z][a-z0-9-]*$/
function isValidCredentialKey(value) {
  const segments = String(value).split('/')
  return segments.length === 2 && segments.every((part) => SEGMENT.test(part))
}

// ---- 键格式 ----

check('凭据键是 <scope>/<id> 两段', CREDENTIAL_KEY.split('/').length === 2, CREDENTIAL_KEY)
check('凭据键符合启动加载端规则', isValidCredentialKey(CREDENTIAL_KEY), CREDENTIAL_KEY)
check('scope 用插件名', CREDENTIAL_KEY.split('/')[0] === 'dsh-hm-meow', CREDENTIAL_KEY)
check('不再使用裸键 meow-agent', CREDENTIAL_KEY !== 'meow-agent', CREDENTIAL_KEY)
check('裸键会被判为非法', !isValidCredentialKey('meow-agent'))
check('带空格的键被判为非法', !isValidCredentialKey('meow agent/default'))
check('段首数字的键被判为非法', !isValidCredentialKey('9meow/default'))
check('三段键被判为非法', !isValidCredentialKey('a/b/c'))

// ---- 读取路径 ----

await checkAsync('readRecord 返回 grant 记录时取出 payload.key', async () => {
  const store = {
    readRecord: async () => ({ kind: 'grant', payload: { key: 'mw_abcdefghijklmnopqrstuv' } }),
  }
  const cred = await readCredentialFrom(store)
  return Boolean(cred && cred.key === 'mw_abcdefghijklmnopqrstuv')
})

await checkAsync('readRecord 是首选方法（即使也有 resolveRecord）', async () => {
  const calls = []
  const store = {
    readRecord: async () => {
      calls.push('read')
      return { kind: 'grant', payload: { key: 'mw_fromreadrecord000000000' } }
    },
    resolveRecord: async () => {
      calls.push('resolve')
      return { kind: 'grant', payload: { key: 'mw_fromresolverecord000000' } }
    },
  }
  const cred = await readCredentialFrom(store)
  return calls[0] === 'read' && cred.key === 'mw_fromreadrecord000000000'
})

await checkAsync('没有 readRecord 时回退到 resolveRecord', async () => {
  const store = { resolveRecord: async () => ({ kind: 'grant', payload: { key: 'mw_fallback' } }) }
  const cred = await readCredentialFrom(store)
  return Boolean(cred && cred.key === 'mw_fallback')
})

await checkAsync('两种方法都没有时返回 null', async () => {
  return (await readCredentialFrom({ listRecords: async () => [] })) === null
})

await checkAsync('store 为空时返回 null', async () => {
  return (await readCredentialFrom(null)) === null && (await readCredentialFrom(undefined)) === null
})

await checkAsync('记录不存在（undefined）时返回 null', async () => {
  return (await readCredentialFrom({ readRecord: async () => undefined })) === null
})

await checkAsync('读取抛错时返回 null 而不上抛', async () => {
  const store = {
    readRecord: async () => {
      throw new Error('boom')
    },
  }
  return (await readCredentialFrom(store)) === null
})

await checkAsync('顶层 key 形态的记录也能读出', async () => {
  const store = { readRecord: async () => ({ kind: 'api-key', key: 'mw_toplevel0000000000000' }) }
  const cred = await readCredentialFrom(store)
  return Boolean(cred && cred.key === 'mw_toplevel0000000000000')
})

await checkAsync('payload 里没有 key 时返回 payload 而不是 null', async () => {
  const store = { readRecord: async () => ({ kind: 'grant', payload: { other: 1 } }) }
  const cred = await readCredentialFrom(store)
  return Boolean(cred && cred.other === 1 && cred.key === undefined)
})

await checkAsync('传入自定义键时按该键读取', async () => {
  let seen = ''
  const store = {
    readRecord: async (key) => {
      seen = key
      return { kind: 'grant', payload: { key: 'mw_custom' } }
    },
  }
  await readCredentialFrom(store, 'other-scope/other-id')
  return seen === 'other-scope/other-id'
})

console.log(`\n${failed === 0 ? 'ALL PASS' : `${failed} FAILED`}  (${passed} passed, ${failed} failed)`)
process.exit(failed === 0 ? 0 : 1)
