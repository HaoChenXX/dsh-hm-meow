/**
 * 凭据键格式回归测试。
 *
 * 1.3.3 及更早版本用裸键 `meow-agent` 存 MeoW API Key。DSH 的
 * credentials-local 在启动加载时会对 records 的每个键调用
 * parseCredentialKey，要求 `<scope>/<id>` 两段、每段匹配
 * /^[a-z][a-z0-9-]*$/。裸键会让 credentials 服务激活失败，连带必需插件
 * 阻塞，整个桌面端起不来；而写入路径不校验，所以问题要到下次启动才暴露。
 *
 * 这里直接读源码里的常量，确保它永远符合启动加载端的规则。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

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

/** 复刻 credentials-local 的 parseCredentialKey 判定。 */
const SEGMENT = /^[a-z][a-z0-9-]*$/
function isValidCredentialKey(value) {
  const segments = String(value).split('/')
  return segments.length === 2 && segments.every((part) => SEGMENT.test(part))
}

const source = readFileSync(join(here, 'index.js'), 'utf8')
const match = /const CREDENTIAL_KEY = '([^']+)'/.exec(source)

check('index.js 里能找到 CREDENTIAL_KEY', Boolean(match))

if (match) {
  const key = match[1]

  check('凭据键是 <scope>/<id> 两段', key.split('/').length === 2, key)
  check('凭据键符合启动加载端规则', isValidCredentialKey(key), key)
  check('scope 用插件名', key.split('/')[0] === 'dsh-hm-meow', key)
  check('id 非空', key.split('/')[1].length > 0, key)
  check('不再使用裸键 meow-agent', key !== 'meow-agent', key)
}

check('裸键 meow-agent 会被判为非法', !isValidCredentialKey('meow-agent'))
check('带空格的键被判为非法', !isValidCredentialKey('meow agent/default'))
check('段首数字的键被判为非法', !isValidCredentialKey('9meow/default'))
check('三段键被判为非法', !isValidCredentialKey('a/b/c'))

console.log(`\n${failed === 0 ? 'ALL PASS' : `${failed} FAILED`}  (${passed} passed, ${failed} failed)`)
process.exit(failed === 0 ? 0 : 1)
