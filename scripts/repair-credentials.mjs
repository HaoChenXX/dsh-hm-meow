#!/usr/bin/env node
/**
 * 修复被写坏的 .credentials.yaml。
 *
 * DSH 的 credentials-local 在启动时对 `records` 里每个键调用
 * parseCredentialKey，要求键是 `<scope>/<id>` 两段、每段匹配
 * /^[a-z][a-z0-9-]*$/。写入路径不校验，所以非法键能写进文件，
 * 但下次启动会让 credentials 服务激活失败，连带必需插件全部阻塞，
 * 整个桌面端起不来。
 *
 * 本脚本删掉所有非法记录键，其余内容原样保留，并在写入前自动备份。
 * 只处理 records；refs 分节不动。
 *
 * 用法：
 *   node scripts/repair-credentials.mjs           # 检查并修复
 *   node scripts/repair-credentials.mjs --dry-run # 只看报告，不改文件
 */

import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const SEGMENT = /^[a-z][a-z0-9-]*$/
const dryRun = process.argv.includes('--dry-run')

const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
const file = join(dshHome, '.credentials.yaml')

if (!existsSync(file)) {
  console.error(`找不到凭据文件：${file}`)
  process.exit(1)
}

const text = readFileSync(file, 'utf8')
const lines = text.split('\n')

/** 定位 records 分节的范围 [start, end)。 */
function recordsRange(all) {
  const start = all.findIndex((line) => /^records:\s*$/.test(line))
  if (start < 0) return null
  let end = all.length
  for (let i = start + 1; i < all.length; i++) {
    // 顶格且非空的行意味着进入下一分节
    if (/^\S/.test(all[i]) && all[i].trim() !== '') {
      end = i
      break
    }
  }
  return { start, end }
}

const range = recordsRange(lines)
if (!range) {
  console.log('文件里没有 records 分节，无需修复。')
  process.exit(0)
}

const bad = []
for (let i = range.start + 1; i < range.end; i++) {
  const match = /^ {2}([^\s:#][^:]*):\s*$/.exec(lines[i])
  if (!match) continue
  const key = match[1]
  const segments = key.split('/')
  const ok = segments.length === 2 && segments.every((s) => SEGMENT.test(s))
  if (!ok) {
    // 记录体到下一个 2 空格键或分节结尾为止
    let stop = i + 1
    while (stop < range.end && !/^ {2}[^\s:#][^:]*:\s*$/.test(lines[stop])) stop++
    bad.push({ key, from: i, to: stop })
  }
}

if (!bad.length) {
  console.log('records 里没有非法键，无需修复。')
  process.exit(0)
}

console.log(`找到 ${bad.length} 个非法记录键：`)
for (const item of bad) console.log(`  ${item.key}  （第 ${item.from + 1} 行起）`)

if (dryRun) {
  console.log('\n--dry-run：未改动文件。')
  process.exit(0)
}

const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
copyFileSync(file, backup)

// 从后往前删，避免行号错位。删空 records 也没关系：加载端把 null 当空映射。
const kept = lines.slice()
for (const item of bad.slice().reverse()) kept.splice(item.from, item.to - item.from)

writeFileSync(file, kept.join('\n'), 'utf8')
console.log(`\n已修复并写入：${file}`)
console.log(`备份：${backup}`)
console.log('现在可以重新启动 DeepSeek Harness。')
