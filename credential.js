/**
 * 凭据读写的唯一入口。
 *
 * 两件事必须对齐，否则 MeoW API Key 会静默失效或者把桌面端起不来：
 *
 * 1. **键格式**：DSH 的 credentials-local 在启动加载时对 `records` 的每个键
 *    调用 parseCredentialKey，要求 `<scope>/<id>` 两段、每段匹配
 *    /^[a-z][a-z0-9-]*$/。写入路径不校验，所以非法键能落盘，但下次启动会
 *    让 credentials 服务激活失败，连带必需插件全部阻塞。1.3.3 及更早版本用
 *    裸键 `meow-agent`，就是这么炸的。
 *
 * 2. **读方法**：provider 暴露的是 `readRecord(key)`，直接返回记录对象
 *    （`{ kind, payload }`）。早期代码去调不存在的 `resolveRecord`，被
 *    `typeof` 守卫挡掉后恒返回 null，于是存在库里的 Key 永远读不到——回复
 *    功能只在设了 MEOW_AGENT_API_KEY 环境变量时才工作。这里保留
 *    `resolveRecord` 作为兜底，但不依赖它。
 */

/** 凭据记录键：`<插件名>/<用途>`，两段都必须是小写连字符标识符。 */
export const CREDENTIAL_KEY = 'dsh-hm-meow/default'

/**
 * 从凭据服务读出 MeoW API Key 记录。
 *
 * @param store 凭据服务（`ctx.get('credentials')`），可能为空。
 * @param key 记录键，默认 {@link CREDENTIAL_KEY}。
 * @returns `{ key }` 形态的对象；读不到或格式不符时返回 null。
 */
export async function readCredentialFrom(store, key = CREDENTIAL_KEY) {
  if (!store || typeof store !== 'object') return null

  const read =
    typeof store.readRecord === 'function'
      ? () => store.readRecord(key)
      : typeof store.resolveRecord === 'function'
        ? () => store.resolveRecord(key)
        : null
  if (!read) return null

  try {
    const record = await read()
    if (!record || typeof record !== 'object') return null
    // grant 记录把 key 放在 payload 里；api-key 记录可能直接放顶层。
    if (record.payload && typeof record.payload === 'object') return record.payload
    if (typeof record.key === 'string') return record
    return null
  } catch {
    /* 记录不存在或不可读：按未配置处理 */
    return null
  }
}
