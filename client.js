window.__ModuleLoader__.load({
  id: 'dsh-hm-meow',
  factory(require) {
    try {
      return boot()
    } catch (error) {
      // 半边加载失败也不能拖累整页的启动审计：降级为一个空的客户端插件。
      try {
        console.warn('[meow-notify] client half disabled after a load error:', error)
      } catch {}
      return { inject: [], apply() {} }
    }

    function boot() {
      const React = require('react')
      const h = React.createElement

      const NS = 'meow-notify'
      const ENDPOINT = '/meow-notify/status'
      const CONFIG_ENDPOINT = '/meow-notify/config'
      const TEST_ENDPOINT = '/meow-notify/test'
      const POLL_MS = 15000

      const DICT = {
        zh: {
          idle: 'MeoW 未连接',
          loading: 'MeoW 连接中…',
          waiting: 'MeoW 已连接 · 待首条推送',
          queued: 'MeoW 发送中 · 队列 {n}',
          pushed: 'MeoW 已推送 {n} 条',
          failedPart: '失败 {n}',
          dryRun: 'MeoW 试运行',
          tipNickname: '昵称：{v}',
          tipLast: '最近：{v}',
          tipAt: '时间：{v}',
          tipQueued: '队列：{v}',
          tipFail: '失败：{v}',
          tipError: '上次错误：{v}',
          tipNoRoute: '未取到插件状态（Host 未运行或状态路由未注册）',
          needsNickname: 'MeoW 未配置昵称 · 点 ⚙ 设置',
          tipNeedsNickname: '还没填 MeoW 昵称，推送不会发出。点右侧 ⚙ 填写后保存。',
          justNow: '刚刚',
          minutesAgo: '{n} 分钟前',
          hoursAgo: '{n} 小时前',
          daysAgo: '{n} 天前',
          muted: 'MeoW 本会话已静音',
          tipToggleOff: '点击：本会话不再推送',
          tipToggleOn: '点击：恢复本会话推送',
          tipNoSession: '尚未定位到当前会话，暂不能切换',
          toggleFailed: '切换失败，请重试',
          gear: '设置',
          settingsTitle: 'MeoW 推送设置',
          close: '关闭',
          save: '保存',
          saving: '保存中…',
          saved: '已保存',
          saveFailed: '保存失败',
          restartHint: '配置已写入；插件会重新加载，界面稍后自动刷新。',
          testing: '发送中…',
          testOk: '测试推送成功',
          testFail: '测试推送失败',
          loadFailed: '读取配置失败',
          groupTarget: '推送目标',
          groupRate: '推送频率',
          groupFormat: '消息格式',
          groupReply: '回复功能',
          groupDebug: '调试',
          fAgentKey: 'MeoW API Key',
          fAgentKeySet: '已配置（{v}）',
          fAgentKeyEmpty: '未配置。留空表示不改动，输入后保存',
          fEnableReply: '启用回复（需要 API Key）',
          fAllowRemoteApproval: '允许手机批准权限（高风险）',
          fAllowRemoteApprovalHint: '开启后，在 MeoW 里选「允许」即可批准权限申请。仅在工作窗口内有效，超时自动交回网页。',
          fConfirmAfterTurn: '每轮完成后确认是否继续',
          fReplyPollMs: '拉取间隔（毫秒）',
          fApprovalWaitMs: '审批等待上限（毫秒）',
          replyHint: '回复功能需要 MeoW API Key（mw_ 开头）。Key 存在凭据服务里，不写入配置文件。',
          fApiBase: '推送地址',
          fNickname: 'MeoW 昵称',
          fTitlePrefix: '标题前缀',
          fCategory: '自定义分类',
          fCategoryHint: '最多 10 个字，留空表示不分类',
          fEnabled: '启用推送',
          fMinInterval: '最小间隔',
          fPerMinute: '每分钟上限',
          fPerHour: '每小时上限',
          fPerDay: '每天上限',
          fHeartbeat: '长任务心跳',
          fTodoCooldown: '待办冷却',
          fQueueLimit: '队列长度',
          fMsgType: '消息类型',
          fHtmlHeight: 'HTML 高度',
          fIncludeSummary: '附带回复摘要',
          fShowCwd: '附带工作目录',
          fMaxSummary: '摘要长度',
          fMaxMessage: '正文长度',
          fTemplate: '消息模板',
          fTemplateHint: '可用占位符：{fields}',
          fTemplateEmpty: '留空使用内置格式',
          fNotifyTurnEnd: '每轮完成',
          fNotifyTodo: '待办进度',
          fNotifyGoal: '目标变化',
          fNotifyDeliverables: '交付物',
          fNotifyTeam: '团队任务',
          fSkipSubagents: '忽略子代理',
          fDryRun: '试运行（不发真实请求）',
          fNotifyOnActivate: '启动确认推送',
          unitMs: '毫秒',
          unitS: '秒',
          unitChars: '字',
          sendTest: '发送测试推送',
          preview: '预览',
          logPath: '发送日志',
          testResult: '服务返回：{v}',
          unknownConfig: '当前 profile 不支持保存配置',
        },
        en: {
          idle: 'MeoW offline',
          loading: 'MeoW connecting…',
          waiting: 'MeoW connected · waiting for first push',
          queued: 'MeoW sending · {n} queued',
          pushed: 'MeoW pushed {n}',
          failedPart: '{n} failed',
          dryRun: 'MeoW dry run',
          tipNickname: 'Nickname: {v}',
          tipLast: 'Last: {v}',
          tipAt: 'At: {v}',
          tipQueued: 'Queued: {v}',
          tipFail: 'Failed: {v}',
          tipError: 'Last error: {v}',
          tipNoRoute: 'Plugin status unavailable (host not running or route unregistered)',
          needsNickname: 'MeoW nickname not set · click ⚙',
          tipNeedsNickname: 'No MeoW nickname yet, so no push leaves this device. Click ⚙ to set one.',
          justNow: 'just now',
          minutesAgo: '{n} min ago',
          hoursAgo: '{n} h ago',
          daysAgo: '{n} d ago',
          muted: 'MeoW muted for this chat',
          tipToggleOff: 'Click: stop pushing this chat',
          tipToggleOn: 'Click: resume this chat',
          tipNoSession: 'No active conversation yet',
          toggleFailed: 'Toggle failed, retry',
          gear: 'Settings',
          settingsTitle: 'MeoW push settings',
          close: 'Close',
          save: 'Save',
          saving: 'Saving…',
          saved: 'Saved',
          saveFailed: 'Save failed',
          restartHint: 'Saved; the plugin reloads and this view refreshes shortly.',
          testing: 'Sending…',
          testOk: 'Test push delivered',
          testFail: 'Test push failed',
          loadFailed: 'Could not load settings',
          groupTarget: 'Delivery target',
          groupRate: 'Rate limits',
          groupFormat: 'Message format',
          groupReply: 'Replies',
          groupDebug: 'Debug',
          fAgentKey: 'MeoW API key',
          fAgentKeySet: 'Configured ({v})',
          fAgentKeyEmpty: 'Not configured. Leave blank to keep the current key.',
          fEnableReply: 'Enable replies (needs API key)',
          fAllowRemoteApproval: 'Allow approving permissions from the phone (risky)',
          fAllowRemoteApprovalHint: 'Lets a MeoW "Allow" reply grant an approval. Only inside the wait window; otherwise the decision returns to the page.',
          fConfirmAfterTurn: 'Ask whether to continue after each turn',
          fReplyPollMs: 'Poll interval (ms)',
          fApprovalWaitMs: 'Approval wait limit (ms)',
          replyHint: 'Replies need a MeoW API key (starts with mw_). The key is kept in the credential store, never in config.',
          fApiBase: 'API base',
          fNickname: 'MeoW nickname',
          fTitlePrefix: 'Title prefix',
          fCategory: 'Category',
          fCategoryHint: 'Up to 10 characters; empty means none',
          fEnabled: 'Enable pushes',
          fMinInterval: 'Min interval',
          fPerMinute: 'Per minute',
          fPerHour: 'Per hour',
          fPerDay: 'Per day',
          fHeartbeat: 'Heartbeat',
          fTodoCooldown: 'Todo cooldown',
          fQueueLimit: 'Queue size',
          fMsgType: 'Message type',
          fHtmlHeight: 'HTML height',
          fIncludeSummary: 'Include summary',
          fShowCwd: 'Include working dir',
          fMaxSummary: 'Summary length',
          fMaxMessage: 'Body length',
          fTemplate: 'Message template',
          fTemplateHint: 'Placeholders: {fields}',
          fTemplateEmpty: 'Empty uses the built-in layout',
          fNotifyTurnEnd: 'Turn finished',
          fNotifyTodo: 'Todo progress',
          fNotifyGoal: 'Goal changes',
          fNotifyDeliverables: 'Deliverables',
          fNotifyTeam: 'Team tasks',
          fSkipSubagents: 'Skip subagents',
          fDryRun: 'Dry run (no real request)',
          fNotifyOnActivate: 'Activation notice',
          unitMs: 'ms',
          unitS: 's',
          unitChars: 'chars',
          sendTest: 'Send test push',
          preview: 'Preview',
          logPath: 'Send log',
          testResult: 'API returned: {v}',
          unknownConfig: 'This profile cannot persist configuration',
        },
      }

      const COLORS = {
        ok: '#22c55e',
        warn: '#eab308',
        bad: '#ef4444',
        idle: '#9ca3af',
      }

      /* ------------------------------------------------------------------ */
      /* 主题 token（不写死颜色，跟随宿主明暗主题）                          */
      /* ------------------------------------------------------------------ */

      const C = {
        text: 'var(--dsw-alias-label-primary, #111827)',
        dim: 'var(--dsw-alias-label-secondary, #6b7280)',
        line: 'var(--dsw-alias-border-subtle, rgba(128,128,128,.28))',
        surface: 'var(--dsw-alias-surface-primary, #1f2430)',
        surface2: 'var(--dsw-alias-surface-secondary, #262c3a)',
        accent: 'var(--dsw-alias-accent-primary, #3b82f6)',
      }

      const S = {
        field: {
          width: '100%',
          boxSizing: 'border-box',
          fontSize: 12,
          lineHeight: 1.5,
          padding: '6px 8px',
          borderRadius: 6,
          border: `1px solid ${C.line}`,
          background: 'var(--dsw-alias-surface-secondary, rgba(0,0,0,.15))',
          color: C.text,
          fontFamily: 'inherit',
          outline: 'none',
        },
        label: { fontSize: 12, color: C.dim, marginBottom: 4, display: 'block' },
        row: { display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 12 },
        group: {
          marginBottom: 16,
          paddingBottom: 12,
          borderBottom: `1px solid ${C.line}`,
        },
        groupTitle: {
          fontSize: 12,
          fontWeight: 600,
          color: C.text,
          marginBottom: 10,
          letterSpacing: '.02em',
        },
        button: {
          fontSize: 12,
          padding: '6px 14px',
          borderRadius: 6,
          border: `1px solid ${C.line}`,
          background: C.surface2,
          color: C.text,
          cursor: 'pointer',
          fontFamily: 'inherit',
        },
        buttonPrimary: {
          fontSize: 12,
          padding: '6px 14px',
          borderRadius: 6,
          border: `1px solid ${C.accent}`,
          background: C.accent,
          color: '#fff',
          cursor: 'pointer',
          fontFamily: 'inherit',
          fontWeight: 600,
        },
        hint: { fontSize: 11, color: C.dim, marginTop: 2, lineHeight: 1.5 },
        error: { fontSize: 12, color: COLORS.bad, marginTop: 8 },
      }

      /* ------------------------------------------------------------------ */
      /* 翻译                                                                */
      /* ------------------------------------------------------------------ */

      function makeTranslator(ctx) {
        const locale = ctx.get('locale')
        const tagOf = () => {
          try {
            const snap = locale && typeof locale.getLocale === 'function' ? locale.getLocale() : null
            if (snap && typeof snap === 'object' && typeof snap.tag === 'string') return snap.tag
            if (typeof snap === 'string') return snap
          } catch {
            /* ignore */
          }
          return 'zh'
        }
        return function t(key, params) {
          const lang = /^en/i.test(tagOf()) ? 'en' : 'zh'
          let text = DICT[lang][key]
          if (text === undefined) text = DICT.zh[key]
          if (text === undefined) return String(key)
          if (params && typeof params === 'object') {
            for (const name of Object.keys(params)) {
              text = text.split(`{${name}}`).join(String(params[name]))
            }
          }
          return text
        }
      }

      function fmtAgo(t, then) {
        const ms = Date.now() - Number(then || 0)
        if (!Number.isFinite(ms) || ms < 0) return ''
        const minutes = Math.floor(ms / 60000)
        if (minutes < 1) return t('justNow')
        if (minutes < 60) return t('minutesAgo', { n: minutes })
        const hours = Math.floor(minutes / 60)
        if (hours < 24) return t('hoursAgo', { n: hours })
        return t('daysAgo', { n: Math.floor(hours / 24) })
      }

      function fmtClock(ts) {
        try {
          const d = new Date(Number(ts))
          if (Number.isNaN(d.getTime())) return ''
          const pad = (n) => String(n).padStart(2, '0')
          return `${pad(d.getHours())}:${pad(d.getMinutes())}`
        } catch {
          return ''
        }
      }

      /* ------------------------------------------------------------------ */
      /* 通用无障碍控件：不依赖 primitives，自己实现                          */
      /* ------------------------------------------------------------------ */

      function Toggle({ checked, onChange, label }) {
        return h(
          'button',
          {
            type: 'button',
            role: 'switch',
            'aria-checked': Boolean(checked),
            'aria-label': label,
            onClick: () => onChange(!checked),
            style: {
              position: 'relative',
              width: 34,
              height: 18,
              borderRadius: 9,
              border: `1px solid ${checked ? C.accent : C.line}`,
              background: checked ? C.accent : 'transparent',
              cursor: 'pointer',
              padding: 0,
              flex: '0 0 auto',
              transition: 'background .15s',
            },
          },
          h('span', {
            'aria-hidden': true,
            style: {
              position: 'absolute',
              top: 2,
              left: checked ? 18 : 2,
              width: 12,
              height: 12,
              borderRadius: '50%',
              background: checked ? '#fff' : C.dim,
              transition: 'left .15s',
            },
          }),
        )
      }

      function Field({ label, hint, children }) {
        return h(
          'div',
          { style: S.row },
          h('span', { style: S.label }, label),
          children,
          hint ? h('span', { style: S.hint }, hint) : null,
        )
      }

      function SwitchRow({ label, checked, onChange }) {
        return h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              marginBottom: 10,
            },
          },
          h('span', { style: { fontSize: 12, color: C.text } }, label),
          h(Toggle, { checked, onChange, label }),
        )
      }

      /* ------------------------------------------------------------------ */
      /* 设置浮层                                                            */
      /* ------------------------------------------------------------------ */

      function makeSettings(t) {
        return function MeowSettings(props) {
          const [data, setData] = React.useState(null)
          const [draft, setDraft] = React.useState({})
          const [status, setStatus] = React.useState('')
          const [error, setError] = React.useState('')
          const [busy, setBusy] = React.useState(false)
          const [testResult, setTestResult] = React.useState('')
          const close = props && typeof props.close === 'function' ? props.close : () => {}

          React.useEffect(() => {
            let alive = true
            fetch(CONFIG_ENDPOINT, { cache: 'no-store', headers: { accept: 'application/json' } })
              .then((res) => (res && res.ok ? res.json() : Promise.reject(new Error('http'))))
              .then((json) => {
                if (!alive || !json || typeof json !== 'object') return
                setData(json)
                setDraft({ ...(json.values || {}) })
              })
              .catch(() => alive && setError(t('loadFailed')))
            return () => {
              alive = false
            }
          }, [])

          // Esc 关闭，符合宿主对话框习惯。
          React.useEffect(() => {
            const onKey = (event) => {
              if (event && event.key === 'Escape') {
                event.stopPropagation()
                close()
              }
            }
            window.addEventListener('keydown', onKey, true)
            return () => window.removeEventListener('keydown', onKey, true)
          }, [close])

          const set = (key) => (value) => setDraft((prev) => ({ ...prev, [key]: value }))

          const save = () => {
            if (busy) return
            setBusy(true)
            setError('')
            setStatus(t('saving'))
            fetch(CONFIG_ENDPOINT, {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify(draft),
            })
              .then((res) => (res ? res.json() : Promise.reject(new Error('http'))))
              .then((json) => {
                if (json && json.ok) {
                  setStatus(t('saved'))
                  setError(json.restartHint === false ? '' : '')
                } else {
                  setStatus('')
                  setError((json && json.error) || t('saveFailed'))
                }
              })
              .catch(() => {
                setStatus('')
                setError(t('saveFailed'))
              })
              .then(() => setBusy(false))
          }

          const sendTest = () => {
            if (busy) return
            setBusy(true)
            setTestResult(t('testing'))
            fetch(TEST_ENDPOINT, { method: 'POST', headers: { accept: 'application/json' } })
              .then((res) => (res ? res.json() : Promise.reject(new Error('http'))))
              .then((json) => {
                const result = (json && json.result) || {}
                const statusText = result.dryRun ? 'dryRun' : String(result.status ?? '?')
                const apiMsg = result.msg || result.error || ''
                setTestResult(`${t('testResult', { v: statusText })}${apiMsg ? ` · ${apiMsg}` : ''}`)
              })
              .catch(() => setTestResult(t('testFail')))
              .then(() => setBusy(false))
          }

          const values = draft && typeof draft === 'object' ? draft : {}
          const fields = (data && data.templateFields) || {}
          const fieldList = Object.keys(fields)
          const numberInput = (key, label, hint) =>
            h(
              Field,
              { key, label, hint },
              h('input', {
                type: 'number',
                style: S.field,
                value: values[key] ?? '',
                onChange: (e) => set(key)(Number(e.target.value)),
              }),
            )
          const textInput = (key, label, hint) =>
            h(
              Field,
              { key, label, hint },
              h('input', {
                type: 'text',
                style: S.field,
                value: values[key] ?? '',
                onChange: (e) => set(key)(e.target.value),
              }),
            )
          const switchRow = (key, label) =>
            h(SwitchRow, { key, label, checked: Boolean(values[key]), onChange: set(key) })

          if (!data) {
            return h(
              'div',
              {
                style: {
                  position: 'fixed',
                  inset: 0,
                  display: 'grid',
                  placeItems: 'center',
                  background: 'rgba(0,0,0,.35)',
                  zIndex: 60,
                },
                onClick: close,
              },
              h(
                'div',
                {
                  onClick: (e) => e.stopPropagation(),
                  style: {
                    padding: 24,
                    borderRadius: 12,
                    background: C.surface,
                    border: `1px solid ${C.line}`,
                    color: C.text,
                    fontSize: 13,
                  },
                },
                error || t('loading'),
              ),
            )
          }

          return h(
            'div',
            {
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': t('settingsTitle'),
              style: {
                position: 'fixed',
                inset: 0,
                display: 'grid',
                placeItems: 'center',
                background: 'rgba(0,0,0,.42)',
                zIndex: 60,
                padding: 16,
              },
              onClick: close,
            },
            h(
              'div',
              {
                onClick: (e) => e.stopPropagation(),
                style: {
                  width: 'min(560px, 100%)',
                  maxHeight: 'min(78vh, 720px)',
                  overflowY: 'auto',
                  borderRadius: 12,
                  background: C.surface,
                  border: `1px solid ${C.line}`,
                  boxShadow: '0 24px 60px rgba(0,0,0,.35)',
                  color: C.text,
                  padding: 18,
                },
              },
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 14,
                  },
                },
                h('strong', { style: { fontSize: 14 } }, t('settingsTitle')),
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: close,
                    'aria-label': t('close'),
                    style: { ...S.button, padding: '2px 8px', border: 'none', background: 'transparent' },
                  },
                  '✕',
                ),
              ),

              // 1. 推送目标
              h(
                'div',
                { style: S.group },
                h('div', { style: S.groupTitle }, t('groupTarget')),
                textInput('apiBase', t('fApiBase')),
                textInput('nickname', t('fNickname')),
                textInput('titlePrefix', t('fTitlePrefix')),
                textInput('category', t('fCategory'), t('fCategoryHint')),
              ),

              // 2. 推送频率
              h(
                'div',
                { style: S.group },
                h('div', { style: S.groupTitle }, t('groupRate')),
                switchRow('enabled', t('fEnabled')),
                numberInput('minIntervalMs', `${t('fMinInterval')}（${t('unitMs')}）`),
                numberInput('maxPerMinute', t('fPerMinute')),
                numberInput('maxPerHour', t('fPerHour')),
                numberInput('maxPerDay', t('fPerDay')),
                numberInput('heartbeatMs', `${t('fHeartbeat')}（${t('unitMs')}，0 关闭）`),
                numberInput('todoCooldownMs', `${t('fTodoCooldown')}（${t('unitMs')}）`),
                numberInput('queueLimit', t('fQueueLimit')),
              ),

              // 3. 消息格式
              h(
                'div',
                { style: S.group },
                h('div', { style: S.groupTitle }, t('groupFormat')),
                h(
                  Field,
                  { label: t('fMsgType') },
                  h(
                    'select',
                    {
                      style: S.field,
                      value: values.msgType || 'text',
                      onChange: (e) => set('msgType')(e.target.value),
                    },
                    h('option', { value: 'text' }, 'text'),
                    h('option', { value: 'html' }, 'html'),
                  ),
                ),
                values.msgType === 'html'
                  ? numberInput('htmlHeight', `${t('fHtmlHeight')}（px）`)
                  : null,
                switchRow('includeSummary', t('fIncludeSummary')),
                switchRow('showCwd', t('fShowCwd')),
                numberInput('maxSummaryChars', `${t('fMaxSummary')}（${t('unitChars')}）`),
                numberInput('maxMessageChars', `${t('fMaxMessage')}（${t('unitChars')}）`),
                switchRow('notifyTurnEnd', t('fNotifyTurnEnd')),
                switchRow('notifyTodoProgress', t('fNotifyTodo')),
                switchRow('notifyGoal', t('fNotifyGoal')),
                switchRow('notifyDeliverables', t('fNotifyDeliverables')),
                switchRow('notifyTeamTasks', t('fNotifyTeam')),
                switchRow('skipSubagents', t('fSkipSubagents')),
                h(
                  Field,
                  {
                    label: t('fTemplate'),
                    hint: t('fTemplateHint', { fields: fieldList.map((f) => `{${f}}`).join(' ') }),
                  },
                  h('textarea', {
                    rows: 6,
                    style: { ...S.field, fontFamily: 'ui-monospace, monospace', resize: 'vertical' },
                    placeholder: t('fTemplateEmpty'),
                    value: values.template ?? '',
                    onChange: (e) => set('template')(e.target.value),
                  }),
                ),
              ),

              // 4. 回复功能
              h(
                'div',
                { style: S.group },
                h('div', { style: S.groupTitle }, t('groupReply')),
                switchRow('enableReply', t('fEnableReply')),
                values.enableReply
                  ? h(
                      'div',
                      null,
                      h(
                        Field,
                        {
                          label: t('fAgentKey'),
                          hint: data.agentKey && data.agentKey.configured
                            ? t('fAgentKeySet', { v: data.agentKey.source })
                            : t('fAgentKeyEmpty'),
                        },
                        h('input', {
                          type: 'password',
                          style: S.field,
                          placeholder: 'mw_...',
                          value: draft.agentApiKey ?? '',
                          autoComplete: 'off',
                          onChange: (e) => setDraft((prev) => ({ ...prev, agentApiKey: e.target.value })),
                        }),
                      ),
                      switchRow('confirmAfterTurn', t('fConfirmAfterTurn')),
                      switchRow('allowRemoteApproval', t('fAllowRemoteApproval')),
                      h('div', { style: S.hint }, t('fAllowRemoteApprovalHint')),
                      numberInput('replyPollMs', `${t('fReplyPollMs')}（≥50000）`),
                      values.allowRemoteApproval
                        ? numberInput('approvalWaitMs', `${t('fApprovalWaitMs')}（毫秒）`)
                        : null,
                      h('div', { style: { ...S.hint, marginTop: 6 } }, t('replyHint')),
                    )
                  : null,
              ),

              // 5. 调试
              h(
                'div',
                { style: { ...S.group, borderBottom: 'none' } },
                h('div', { style: S.groupTitle }, t('groupDebug')),
                switchRow('dryRun', t('fDryRun')),
                switchRow('notifyOnActivate', t('fNotifyOnActivate')),
                data.logPath
                  ? h('div', { style: S.hint }, `${t('logPath')}：${data.logPath}`)
                  : null,
              ),

              error ? h('div', { style: S.error }, error) : null,
              status ? h('div', { style: { ...S.hint, color: COLORS.ok } }, status) : null,
              testResult ? h('div', { style: S.hint }, testResult) : null,

              h(
                'div',
                { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 } },
                h(
                  'button',
                  { type: 'button', style: S.button, onClick: sendTest, disabled: busy },
                  t('sendTest'),
                ),
                h(
                  'button',
                  { type: 'button', style: S.buttonPrimary, onClick: save, disabled: busy },
                  busy ? t('saving') : t('save'),
                ),
              ),
            ),
          )
        }
      }

      /* ------------------------------------------------------------------ */
      /* composer 胶囊 + 齿轮                                                */
      /* ------------------------------------------------------------------ */

      function makeIndicator(t, openSettings) {
        return function MeoWIndicator(props) {
          const [snap, setSnap] = React.useState(null)
          const [offline, setOffline] = React.useState(false)
          const [busy, setBusy] = React.useState(false)
          const [flash, setFlash] = React.useState('')

          const sessionId = (() => {
            if (!props) return ''
            const raw = props.sessionId || (props.session && props.session.id)
            return typeof raw === 'string' ? raw : ''
          })()

          React.useEffect(() => {
            let alive = true
            let timer = null
            const pull = () => {
              if (!alive) return
              const url = sessionId ? `${ENDPOINT}?sessionId=${encodeURIComponent(sessionId)}` : ENDPOINT
              fetch(url, { cache: 'no-store', headers: { accept: 'application/json' } })
                .then((res) => (res && res.ok ? res.json() : Promise.reject(new Error('http'))))
                .then((json) => {
                  if (!alive) return
                  setSnap(json)
                  setOffline(false)
                })
                .catch(() => alive && setOffline(true))
            }
            pull()
            timer = setInterval(pull, POLL_MS)
            return () => {
              alive = false
              if (timer) clearInterval(timer)
            }
          }, [sessionId])

          let tone = 'idle'
          let text = t('loading')
          let extra = null
          const titleLines = []

          if (offline) {
            text = t('idle')
            titleLines.push(t('tipNoRoute'))
          } else if (snap) {
            const sentOk = Number(snap.sentOk) || 0
            const sentFail = Number(snap.sentFail) || 0
            const queued = Number(snap.queued) || 0
            if (snap.needsNickname) {
              // 没有昵称时任何"已连接/已推送"都会误导，优先提示去配置。
              tone = 'warn'
              text = t('needsNickname')
            } else if (snap.dryRun) {
              tone = 'warn'
              text = t('dryRun')
            } else if (queued > 0) {
              tone = 'warn'
              text = t('queued', { n: queued })
            } else if (sentOk + sentFail === 0) {
              tone = 'ok'
              text = t('waiting')
            } else {
              tone = snap.lastOk === false ? 'bad' : 'ok'
              text = t('pushed', { n: sentOk })
              const ago = fmtAgo(t, snap.lastPushAt)
              if (ago) text = `${text} · ${ago}`
              if (sentFail > 0) {
                extra = h('span', { style: { color: COLORS.bad, marginLeft: 4 } }, t('failedPart', { n: sentFail }))
              }
            }
            if (snap.needsNickname) titleLines.push(t('tipNeedsNickname'))
            else if (snap.nickname) titleLines.push(t('tipNickname', { v: snap.nickname }))
            if (snap.lastTitle) titleLines.push(t('tipLast', { v: snap.lastTitle }))
            if (snap.lastPushAt) titleLines.push(t('tipAt', { v: fmtClock(snap.lastPushAt) }))
            titleLines.push(t('tipQueued', { v: queued }))
            if (sentFail > 0) titleLines.push(t('tipFail', { v: sentFail }))
            if (snap.lastError) titleLines.push(t('tipError', { v: String(snap.lastError).slice(0, 120) }))
            if (snap.muted === true) {
              tone = 'idle'
              text = t('muted')
              extra = null
            }
          }

          titleLines.push(
            sessionId ? (snap && snap.muted === true ? t('tipToggleOn') : t('tipToggleOff')) : t('tipNoSession'),
          )

          const toggle = () => {
            if (!sessionId || busy) return
            setBusy(true)
            setFlash('')
            const target = snap && snap.muted === true ? '0' : '1'
            const url = `${ENDPOINT.replace('/status', '/toggle')}?sessionId=${encodeURIComponent(sessionId)}&value=${target}`
            fetch(url, { cache: 'no-store', headers: { accept: 'application/json' } })
              .then((res) => (res && res.ok ? res.json() : Promise.reject(new Error('http'))))
              .then((data) => {
                if (data && typeof data === 'object' && data.ok !== false) {
                  setSnap(data)
                  setOffline(false)
                } else {
                  setFlash(t('toggleFailed'))
                }
              })
              .catch(() => setFlash(t('toggleFailed')))
              .then(() => setBusy(false))
          }

          const interactive = Boolean(sessionId)

          return h(
            'div',
            {
              style: { display: 'inline-flex', alignItems: 'center', gap: 6 },
            },
            h(
              'div',
              {
                title: titleLines.join('\n'),
                role: interactive ? 'button' : undefined,
                tabIndex: interactive ? 0 : undefined,
                onClick: interactive ? toggle : undefined,
                onKeyDown: interactive
                  ? (event) => {
                      try {
                        if (event && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault()
                          toggle()
                        }
                      } catch {
                        /* ignore */
                      }
                    }
                  : undefined,
                'aria-pressed': snap ? snap.muted === true : undefined,
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  lineHeight: 1.4,
                  color: 'var(--dsw-alias-label-secondary, #6b7280)',
                  userSelect: 'none',
                  whiteSpace: 'nowrap',
                  cursor: interactive ? 'pointer' : 'default',
                  opacity: busy ? 0.6 : snap && snap.muted === true ? 0.75 : 1,
                },
              },
              h('span', {
                'aria-hidden': true,
                style: {
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: COLORS[tone] || COLORS.idle,
                  boxShadow: tone === 'ok' ? `0 0 0 2px ${COLORS.ok}22` : 'none',
                  flex: '0 0 auto',
                },
              }),
              h('span', null, text),
              extra,
              flash ? h('span', { style: { color: COLORS.bad, marginLeft: 4 } }, flash) : null,
            ),
            // 齿轮：打开设置浮层
            h(
              'button',
              {
                type: 'button',
                title: t('gear'),
                'aria-label': t('gear'),
                onClick: (event) => {
                  try {
                    event.stopPropagation()
                  } catch {
                    /* ignore */
                  }
                  openSettings()
                },
                style: {
                  border: 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  padding: '0 2px',
                  fontSize: 11,
                  lineHeight: 1,
                  color: 'var(--dsw-alias-label-secondary, #6b7280)',
                  opacity: 0.75,
                },
              },
              '⚙',
            ),
          )
        }
      }

      return {
        inject: ['slots'],
        apply(ctx) {
          const t = makeTranslator(ctx)

          // 用一个 store 承载"设置面板是否打开"，两个插槽共享同一份状态。
          const settingsStore = (() => {
            let open = false
            const listeners = new Set()
            const emit = () => {
              for (const fn of listeners) {
                try {
                  fn(open)
                } catch {
                  /* ignore */
                }
              }
            }
            return {
              isOpen: () => open,
              set(next) {
                if (open === next) return
                open = next
                emit()
              },
              subscribe(fn) {
                listeners.add(fn)
                return () => listeners.delete(fn)
              },
            }
          })()

          const openSettings = () => settingsStore.set(true)

          const Settings = makeSettings(t)
          const Indicator = makeIndicator(t, openSettings)

          ctx.slots.inject('conversation.composer.dock', () =>
            ctx.slots.register(
              {
                name: 'conversation.composer.dock',
                id: 'meow-notify-status',
                order: 6,
              },
              Indicator,
            ),
          )

          // 浮层：读 settingsStore，打开时渲染设置面板。
          ctx.slots.inject('shell.overlay', () =>
            ctx.slots.register(
              {
                name: 'shell.overlay',
                id: 'meow-notify.settings',
              },
              function MeowSettingsLayer() {
                const [open, setOpen] = React.useState(settingsStore.isOpen())
                React.useEffect(() => settingsStore.subscribe(setOpen), [])
                if (!open) return null
                return h(Settings, { close: () => settingsStore.set(false) })
              },
            ),
          )
        },
      }
    }
  },
})
