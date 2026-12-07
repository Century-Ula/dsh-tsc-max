/**
 * dsh-TSC-MAX — client half (Web).
 *
 * v3.0.0 turns the whale into the feature itself:
 *
 *   1. `conversation.input.right` — the whale button. It reads the composer
 *      draft through the host's `useInput` selector hook, sends it to
 *      `/dsh-tsc-max/api/optimize`, and writes the answer back with
 *      `inputActions.setDraft()` + `persistDraft()`. The user's own submit
 *      button stays the only way a message is sent: nothing here auto-submits.
 *   2. `settings.section` — the rules console, formerly a floating panel. It
 *      lives in the settings page like every other DSH plugin, so the composer
 *      row stays clean (that was the "点开图标文字不显示" problem's real fix: a
 *      floating panel inside the docked composer gets clipped).
 *
 * Contract notes, both learned the hard way:
 *   - `InputState` is a snapshot store: select with `useInput((state) => state.draft)`.
 *   - `slots` and the loader are not guaranteed at cold boot; both are awaited
 *     (`ctx.inject(['slots'])`, loader polling) instead of probed once.
 *
 * Written by hand, no build step: the loader only hands us `require('react')`,
 * and CSS uses the host's own theme tokens so light/dark/换肤 all follow along.
 */

/* -------------------------------------------------------------------------- */
/* Boot beacon                                                                */
/* -------------------------------------------------------------------------- */
/* One POST per cold load tells the host "the browser really fetched this file".
 * That is the only way to tell a served-but-never-executed bundle apart from a
 * bundle that is missing from the page's boot graph entirely — the two failures
 * look identical from the host side. Fire-and-forget: a beacon must never be
 * able to break the chat page. */
const CLIENT_VERSION = '3.6.0'

const beacon = (stage, detail) => {
  try {
    fetch('/dsh-tsc-max/api/client-hello', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: CLIENT_VERSION, stage, detail }),
      keepalive: true,
    }).catch(() => {})
  } catch (error) {
    /* offline or blocked: there is nothing to report */
  }
}

beacon('file')

/** 量一次输入框底部那排按钮（图标 / 热区），把实测尺寸当作 beacon 送回宿主：
 * 这样「图标真的 20px、热区真的 ≥32px」有数据可查，不必靠肉眼。 */
function composerMetrics() {
  try {
    if (typeof document === 'undefined') return null
    const card = document.querySelector('[data-composer-card]')
    if (card === null) return null
    const buttons = Array.from(card.querySelectorAll('button')).slice(0, 12)
    if (buttons.length === 0) return null
    return buttons.map((button) => {
      const box = button.getBoundingClientRect()
      const icon = button.querySelector('svg')
      const iconBox = icon === null ? null : icon.getBoundingClientRect()
      return {
        label: String(button.getAttribute('aria-label') ?? button.className ?? 'button').slice(0, 32),
        w: Math.round(box.width),
        h: Math.round(box.height),
        icon: iconBox === null ? null : Math.round(iconBox.width),
      }
    })
  } catch (error) {
    beacon('metrics:error', error?.message ?? String(error))
    return null
  }
}

function scheduleComposerMetrics() {
  if (typeof window === 'undefined') return
  const run = () => {
    const rows = composerMetrics()
    if (rows !== null) beacon('metrics', JSON.stringify(rows))
  }
  // 卡片可能比插件挂载晚一帧出现：量两个时间点就够了。
  window.setTimeout(run, 400)
  window.setTimeout(run, 1600)
}

/* A cold page can reach this file before the module loader exists: the entry is
 * fetched while the shell is still booting, and calling
 * `window.__ModuleLoader__.load` unconditionally threw — leaving the chat page
 * healthy, the plugin absent, and the only trace a beacon nobody could read.
 * That is exactly the shape of the "✦ 不出现" bug. So wait for the loader for
 * ~10 s, and if it never arrives say so out loud instead of vanishing. */
const LOADER_RETRY_MS = 100
const LOADER_RETRY_LIMIT = 100

const install = () => window.__ModuleLoader__.load({
  id: 'dsh-tsc-max',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    beacon('factory')

    const NS = 'dsh-tsc-max'
    const API = '/dsh-tsc-max/api'
    /* 与模块作用域的信标版本同源，避免两处字面量再次漂移。 */
    const VERSION = CLIENT_VERSION

    /* Composer seat: right of the model picker, before the submit button. */
    const SLOT = 'conversation.input.right'
    const FALLBACK_SLOT = 'conversation.input.left'
    /* The rules console is a settings page section, not a floating panel. */
    const SETTINGS_SLOT = 'settings.section'
    /* 侧栏导航行的小图标：id 必须与 section 的 id 相同，否则 shell 不会替我们渲染。 */
    const SETTINGS_ICON_SLOT = 'settings.section.icon'
    const SETTINGS_ID = 'dsh-tsc-max'
    const SETTINGS_ORDER = 16

    /* ------------------------------------------------------------------ */
    /* Whale glyph (mirror of lib/whale.js — kept in sync by a test)       */
    /* ------------------------------------------------------------------ */

    const WHALE_TRIM_SIZE = 22
    const WHALE_VIEWBOX = '0 0 24 24'
    /* 官方 DeepSeek 鲸鱼（@deepseek-ai/dsh-client-ui-primitives 的 FishLogo）。
     * 与 lib/whale.js 逐字节一致（test/whale.test.mjs 比对），客户端没有 ESM import。 */
    const WHALE_OFFICIAL = 'M22.9168 1.43018C22.6713 1.31018 22.5658 1.53918 22.4223 1.65519C22.3733 1.69269 22.3318 1.74169 22.2903 1.78669C21.9317 2.1697 21.5127 2.42121 20.9657 2.39121C20.1657 2.34621 19.4827 2.59771 18.8787 3.20973C18.7502 2.45521 18.3236 2.0047 17.6746 1.71569C17.3351 1.56568 16.9916 1.41518 16.7536 1.08867C16.5876 0.856163 16.5421 0.597155 16.4591 0.341647C16.4061 0.187643 16.3536 0.0301382 16.1761 0.00363739C15.9836 -0.0263635 15.9081 0.135141 15.8326 0.270145C15.5306 0.822162 15.4136 1.43018 15.4251 2.0462C15.4516 3.43174 16.0366 4.53527 17.1991 5.3203C17.3311 5.4103 17.3651 5.5003 17.3236 5.63181C17.2441 5.90231 17.1501 6.16482 17.0671 6.43533C17.0141 6.60784 16.9351 6.64584 16.7501 6.57033C16.1121 6.30383 15.5611 5.90931 15.074 5.4328C14.2475 4.63328 13.5 3.75075 12.568 3.05973C12.349 2.89822 12.13 2.74822 11.9034 2.60522C10.9524 1.68169 12.028 0.923165 12.277 0.833162C12.5375 0.739159 12.3675 0.41615 11.5259 0.42015C10.6844 0.42365 9.91439 0.705658 8.93286 1.08117C8.78935 1.13767 8.63835 1.17867 8.48384 1.21267C7.59332 1.04367 6.66829 1.00617 5.70226 1.11517C3.88321 1.31768 2.43016 2.1777 1.36213 3.64575C0.0790928 5.4103 -0.222916 7.41536 0.146595 9.50642C0.535106 11.7105 1.66014 13.535 3.38869 14.9616C5.18125 16.4406 7.24581 17.1657 9.60138 17.0266C11.0319 16.9441 12.6245 16.7526 14.421 15.2321C14.874 15.4576 15.3496 15.5476 16.1381 15.6151C16.7456 15.6716 17.3306 15.5851 17.7836 15.4911C18.4931 15.3411 18.4441 14.6841 18.1876 14.5636C16.1081 13.595 16.5646 13.9891 16.1496 13.67C17.2061 12.42 18.8202 10.1979 19.3182 7.17235C19.3672 6.83834 19.4297 6.36783 19.4222 6.09732C19.4182 5.93231 19.4562 5.86831 19.6447 5.84931C20.1657 5.78931 20.6712 5.64681 21.1357 5.3913C22.4833 4.65528 23.0268 3.44624 23.1548 1.9972C23.1738 1.77569 23.1508 1.54668 22.9168 1.43018ZM11.1749 14.4736C9.15936 12.889 8.18184 12.3675 7.77832 12.39C7.40081 12.4125 7.46881 12.8445 7.55182 13.126C7.63882 13.404 7.75182 13.5955 7.91033 13.8396C8.01983 14.0011 8.09533 14.2411 7.80083 14.4216C7.15181 14.8231 6.02327 14.2866 5.97027 14.2601C4.65673 13.4865 3.5587 12.4655 2.78467 11.069C2.03715 9.72493 1.60314 8.28289 1.53164 6.74384C1.51264 6.37233 1.62214 6.24082 1.99215 6.17332C2.47916 6.08332 2.98118 6.06432 3.46769 6.13582C5.52476 6.43633 7.27581 7.35586 8.74385 8.8129C9.58188 9.64243 10.2159 10.634 10.8689 11.6025C11.5634 12.631 12.3105 13.611 13.262 14.4146C13.598 14.6961 13.866 14.9101 14.1225 15.0681C13.349 15.1546 12.058 15.1731 11.1749 14.4746L11.1749 14.4736ZM12.141 8.25988C12.141 8.09488 12.273 7.96338 12.439 7.96338C12.4765 7.96338 12.5105 7.97088 12.541 7.98188C12.5825 7.99688 12.6205 8.01938 12.6505 8.05338C12.7035 8.10588 12.7335 8.18088 12.7335 8.25988C12.7335 8.42489 12.6015 8.55639 12.4355 8.55639C12.2695 8.55639 12.141 8.42489 12.141 8.25988ZM15.1415 9.79893C14.949 9.87793 14.7565 9.94544 14.5715 9.95294C14.2845 9.96794 13.9715 9.85143 13.8015 9.70893C13.5375 9.48742 13.3485 9.36342 13.2695 8.97691C13.2355 8.8119 13.2545 8.55639 13.2845 8.40989C13.3525 8.09438 13.277 7.89187 13.0545 7.70787C12.8735 7.55786 12.643 7.51636 12.39 7.51636C12.2955 7.51636 12.209 7.47486 12.1445 7.44136C12.039 7.38886 11.9519 7.25735 12.035 7.09585C12.0615 7.04335 12.19 6.91584 12.22 6.89334C12.5635 6.69784 12.9595 6.76184 13.326 6.90834C13.6655 7.04735 13.9225 7.30236 14.292 7.66287C14.6695 8.09838 14.7375 8.21838 14.9525 8.54539C15.1225 8.8009 15.277 9.06341 15.3831 9.36392C15.4471 9.55142 15.3641 9.70493 15.1415 9.79893Z'
    /* 官方包围盒 23.397 × 17.192（中心 11.475/8.570）→ 24 网格：
     * 等比缩放到宽度 19.70（与替换前的墨迹等宽），中心对齐旧墨迹中心 (12.75, 11.70)。 */
    const WHALE_SCALE = 0.8422
    const WHALE_TRANSFORM = 'translate(3.085 4.482) scale(0.8422)'
    const WHALE_PARTS_LOCAL = { OFFICIAL: WHALE_OFFICIAL }

    /**
     * Render the official whale at one size.
     *
     * 一条路径 + evenodd：眼洞、腹鳍镂空都是路径自带的负空间，不再分档、不再拼接。
     */
    const Whale = ({ size = 22 } = {}) => {
      const pixels = Number(size) || 22
      return h(
        'svg',
        {
          className: 'tscm-whale',
          width: pixels,
          height: pixels,
          viewBox: WHALE_VIEWBOX,
          role: 'img',
          'aria-label': 'dsh-TSC-MAX',
          focusable: 'false',
        },
        h(
          'g',
          { transform: WHALE_TRANSFORM },
          h('path', { d: WHALE_PARTS_LOCAL.OFFICIAL, fill: 'currentColor', fillRule: 'evenodd' }),
        ),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Host API client                                                    */
    /* ------------------------------------------------------------------ */

    /** One JSON request; every failure is normalized to `{ ok:false, error }`. */
    const request = async (method, path, body) => {
      try {
        const response = await fetch(`${API}${path}`, {
          method,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        const payload = await response.json().catch(() => null)
        if (payload === null) return { ok: false, error: `HTTP ${response.status}（响应不是 JSON）` }
        if (payload.ok === false) return { ok: false, ...payload, error: payload.error ?? `HTTP ${response.status}` }
        return { ok: response.ok, status: response.status, ...payload }
      } catch (error) {
        return { ok: false, error: `请求失败：${error?.message ?? error}` }
      }
    }

    const shortError = (value) => {
      const text = String(value ?? '').replace(/\s+/g, ' ').trim()
      return text.length > 120 ? `${text.slice(0, 119)}…` : text
    }

    /**
     * 侧栏导航行的小图标。
     *
     * ownerProps 只有 `size` 与 `active`：shell 自己画按钮和文字，这里只负责
     * 中间那个图形。尺寸由宿主给（16），颜色用 currentColor 跟随主题。
     */
    const SectionIcon = ({ size = 16, active = false } = {}) =>
      h('span', { className: `tscm-navicon${active ? ' tscm-navicon--active' : ''}` }, h(Whale, { size }))

    /* ------------------------------------------------------------------ */
    /* 1) The whale: one click, a better draft                            */
    /* ------------------------------------------------------------------ */

    /** 每次点击一个 id：双击/重发同 id 时服务端直接复用上一次结果。 */
    const newRequestId = () => {
      try {
        if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
      } catch {
        /* 老浏览器没有 crypto.randomUUID → 退回时间戳+随机串 */
      }
      return `opt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    }

    function OptimizeButton(props) {
      const { useInput, inputActions } = props ?? {}
      /* Selecting the draft string re-renders the button whenever the composer
       * changes — that is what keeps the empty state and the compare buttons honest. */
      let draft = ''
      try {
        if (typeof useInput === 'function') draft = useInput((state) => (typeof state?.draft === 'string' ? state.draft : '')) ?? ''
      } catch {
        draft = ''
      }
      const text = typeof draft === 'string' ? draft : ''
      const hasText = text.trim() !== ''

      /* phase 只描述「鲸鱼按钮此刻的脸」：idle / busy / done / error。
       * pair 描述「这一轮优化留下的两份文稿」，只要用户在对比它们就一直挂着。 */
      const [phase, setPhase] = React.useState('idle')
      const [note, setNote] = React.useState('')
      const [pair, setPair] = React.useState(null)
      const [view, setView] = React.useState('optimized')
      const timerRef = React.useRef(null)
      const runRef = React.useRef(0)
      const phaseRef = React.useRef('idle')
      /* Synchronous double-click guard: state lands a render later, this does not. */
      const busyRef = React.useRef(false)
      const textRef = React.useRef(text)
      phaseRef.current = phase
      textRef.current = text

      const stopTimer = () => {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
      }

      React.useEffect(() => () => stopTimer(), [])

      /* 用户自己动过手了：对比失去意义，收起「对比原文 / 还原」。 */
      React.useEffect(() => {
        if (pair === null) return
        if (text !== pair.before && text !== pair.after) {
          setPair(null)
          setPhase('idle')
          setNote('')
        }
      }, [text, pair])

      const say = (message, ms = 2600) => {
        stopTimer()
        setNote(message)
        timerRef.current = setTimeout(() => setNote(''), ms)
      }

      const writeDraft = (value) => {
        const actions = inputActions
        if (actions === null || actions === undefined) return { ok: false, error: '宿主没有提供 inputActions，无法回填' }
        if (typeof actions.setDraft !== 'function') return { ok: false, error: '当前 DSH 版本不支持 setDraft，无法回填' }
        try {
          actions.setDraft(value)
          if (typeof actions.persistDraft === 'function') actions.persistDraft()
          return { ok: true }
        } catch (error) {
          return { ok: false, error: `回填失败：${error?.message ?? error}` }
        }
      }

      const optimize = async () => {
        if (busyRef.current || phaseRef.current === 'busy') return
        const before = textRef.current
        if (before.trim() === '') return
        busyRef.current = true

        const run = (runRef.current += 1)
        setPhase('busy')
        setPair(null)
        setView('optimized')
        say('优化中…', 60_000)

        const result = await request('POST', '/optimize', { text: before, requestId: newRequestId() })

        /* 又点了一次，或者已经还原：这个响应过期了，任何情况下都不许写回。 */
        if (runRef.current !== run) {
          busyRef.current = false
          return
        }
        /* 期间草稿被改过：覆盖会吃掉用户刚打的字。 */
        if (textRef.current !== before) {
          setPhase('idle')
          say('草稿已改动，本次结果已丢弃')
          busyRef.current = false
          return
        }
        if (result.ok !== true) {
          setPhase('error')
          say(shortError(result.error ?? '优化失败'), 9000)
          busyRef.current = false
          return
        }
        const after = typeof result.text === 'string' ? result.text : ''
        if (after.trim() === '') {
          setPhase('error')
          say('模型没有返回可用内容', 9000)
          busyRef.current = false
          return
        }
        if (after === before) {
          setPhase('done')
          say('模型认为已经是最佳表述')
          busyRef.current = false
          return
        }
        const written = writeDraft(after)
        if (!written.ok) {
          setPhase('error')
          say(written.error, 9000)
          busyRef.current = false
          return
        }
        setPair({ before, after })
        setView('optimized')
        setPhase('done')
        say(`已优化 ${before.length}→${after.length} 字，可用「对比/还原」回看`)
        busyRef.current = false
      }

      /* 对比：不弹浮层（composer 会裁剪），直接在输入框里来回切两份文稿。 */
      const compare = () => {
        const current = pair
        if (current === null) return
        const next = view === 'optimized' ? 'original' : 'optimized'
        const written = writeDraft(next === 'original' ? current.before : current.after)
        if (!written.ok) {
          setPhase('error')
          say(written.error, 6000)
          return
        }
        setView(next)
        setPhase('done')
        say(next === 'original' ? '对照：原文' : '对照：优化后')
      }

      /* 还原：把原始文稿写回并彻底收摊，这一轮优化作废。 */
      const restore = () => {
        const current = pair
        if (current === null) return
        runRef.current += 1
        const written = writeDraft(current.before)
        if (!written.ok) {
          setPhase('error')
          say(written.error, 6000)
          return
        }
        setPair(null)
        setView('optimized')
        setPhase('idle')
        say('已还原到优化前', 2400)
      }

      /* 空内容 = 没有图标（不是灰按钮）：需求第一条就是这么写的。 */
      if (!hasText) return null

      const busy = phase === 'busy'
      const title = busy
        ? '正在优化…'
        : phase === 'error'
          ? '优化失败，点一下重试'
          : '一键优化提示词（不改变原意与输出类型）'

      return h(
        'div',
        { className: 'tscm-seat', 'data-phase': phase },
        h(
          'button',
          {
            type: 'button',
            className: `tscm-whale-btn${busy ? ' tscm-whale-btn--busy' : ''}${phase === 'error' ? ' tscm-whale-btn--error' : ''}`,
            title,
            'aria-label': title,
            'aria-busy': busy,
            disabled: busy,
            onClick: optimize,
          },
          h(Whale, { size: 22 }),
        ),
        pair === null
          ? null
          : h(
              'button',
              {
                type: 'button',
                className: 'tscm-chip',
                title: view === 'optimized' ? '显示优化前的原文' : '回到优化后的版本',
                onClick: compare,
              },
              view === 'optimized' ? '对比原文' : '对比优化',
            ),
        pair === null
          ? null
          : h('button', { type: 'button', className: 'tscm-chip', title: '还原到优化前的文字', onClick: restore }, '还原'),
        note === '' ? null : h('span', { className: `tscm-chip tscm-chip--note tscm-chip--${phase}`, title: note }, note),
      )
    }

    /* ------------------------------------------------------------------ */
    /* 2) Settings page: the rules console                                */
    /* ------------------------------------------------------------------ */

    const MODE_LABELS = { enhance: '增强（补背景/范围/要求/验收）', polish: '润色（保留原意）', tighten: '精简（去掉冗余）', structure: '结构化（补全要点）' }

    const labelOfMode = (mode) => MODE_LABELS[mode] ?? mode

    const line = (label, value) =>
      h('div', { className: 'tscm-line' }, h('span', { className: 'tscm-line__k' }, label), h('span', { className: 'tscm-line__v' }, value))

    function Switch({ checked, onChange, label, disabled }) {
      return h(
        'label',
        { className: `tscm-switch${disabled ? ' tscm-switch--disabled' : ''}` },
        h('input', { type: 'checkbox', checked: checked === true, disabled: disabled === true, onChange: (event) => onChange(event.target.checked) }),
        h('span', { className: 'tscm-switch__track' }, h('span', { className: 'tscm-switch__dot' })),
        label === undefined ? null : h('span', { className: 'tscm-switch__label' }, label),
      )
    }

    function Select({ value, options, onChange, disabled }) {
      return h(
        'select',
        { className: 'tscm-input tscm-select', value, disabled: disabled === true, onChange: (event) => onChange(event.target.value) },
        options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
      )
    }

    function NumberInput({ value, min, max, step, onChange, disabled }) {
      return h('input', {
        className: 'tscm-input tscm-input--num',
        type: 'number',
        value,
        min,
        max,
        step: step ?? 1,
        disabled: disabled === true,
        onChange: (event) => {
          const parsed = Number(event.target.value)
          if (Number.isFinite(parsed)) onChange(parsed)
        },
      })
    }

    function SettingsSection() {
      const [loading, setLoading] = React.useState(true)
      const [config, setConfig] = React.useState(null)
      const [status, setStatus] = React.useState(null)
      const [rules, setRules] = React.useState(null)
      const [rulesText, setRulesText] = React.useState('')
      const [dirty, setDirty] = React.useState(false)
      const [busy, setBusy] = React.useState('')
      const [note, setNote] = React.useState(null)

      const refresh = React.useCallback(async () => {
        setLoading(true)
        const [configResult, statusResult, rulesResult] = await Promise.all([
          request('GET', '/config'),
          fetch('/dsh-tsc-max/api/status')
            .then((response) => (response.ok ? response.json() : null))
            .catch(() => null),
          request('GET', '/rules'),
        ])
        if (configResult.ok) setConfig(configResult.config)
        if (statusResult !== null) setStatus(statusResult)
        if (rulesResult.ok) {
          setRules(rulesResult)
          setRulesText(typeof rulesResult.text === 'string' ? rulesResult.text : '')
          setDirty(false)
        }
        setLoading(false)
      }, [])

      React.useEffect(() => {
        refresh()
      }, [refresh])

      const patch = async (next, message) => {
        setBusy('config')
        setNote(null)
        const result = await request('PATCH', '/config', next)
        setBusy('')
        if (!result.ok) {
          setNote({ tone: 'error', text: shortError(result.error) })
          return false
        }
        setConfig(result.config)
        setNote({ tone: 'ok', text: message })
        return true
      }

      const saveRules = async () => {
        setBusy('rules')
        setNote(null)
        const result = await request('PUT', '/rules', { text: rulesText })
        setBusy('')
        if (!result.ok) {
          setNote({ tone: 'error', text: shortError(result.error) })
          return
        }
        setRules(result)
        setDirty(false)
        const errorCount = Array.isArray(result.errors) ? result.errors.length : 0
        setNote({
          tone: errorCount === 0 ? 'ok' : 'warn',
          text: errorCount === 0 ? `已保存 ${result.count ?? 0} 条规则（热生效）` : `已保存，但有 ${errorCount} 条规则有问题`,
        })
      }

      const toggleRule = async (id, enabled) => {
        setBusy(`rule:${id}`)
        const result = await request('POST', '/rules/toggle', { id, enabled })
        setBusy('')
        if (!result.ok) {
          setNote({ tone: 'error', text: shortError(result.error) })
          return
        }
        setRules(result)
        if (typeof result.text === 'string') setRulesText(result.text)
        setNote({ tone: 'ok', text: `规则 ${id} 已${enabled ? '启用' : '停用'}` })
      }

      const resetConfig = async () => {
        setBusy('reset')
        const result = await request('DELETE', '/config')
        setBusy('')
        if (!result.ok) {
          setNote({ tone: 'error', text: shortError(result.error) })
          return
        }
        setConfig(result.config)
        setNote({ tone: 'ok', text: '已清除页面内保存的配置，回到 profile 默认值' })
      }

      const copyPath = async (value) => {
        try {
          await navigator.clipboard.writeText(value)
          setNote({ tone: 'ok', text: '路径已复制' })
        } catch {
          setNote({ tone: 'warn', text: value })
        }
      }

      const optimize = config?.optimize ?? {}
      const optimizeAvailable = status?.optimize?.available === true
      const rulesCount = rules?.count ?? 0
      const summary = status?.summary ?? {}
      const health = status?.health ?? {}
      const lastSeen = status?.clientSeen ?? null
      const off = config?.enabled === false
      const disabled = config === null || busy === 'config'

      /** 一行设置：左标签（可带说明），右控件。与 DSH 设置页的行样式一致。 */
      const row = (key, label, control, hint) =>
        h(
          'div',
          { key, className: 'tscm-row' },
          h(
            'div',
            { className: 'tscm-row__label' },
            h('span', { className: 'tscm-row__name' }, label),
            hint ? h('span', { className: 'tscm-row__hint' }, hint) : null,
          ),
          h('div', { className: 'tscm-row__control' }, control),
        )

      /** 一组设置：`● 标题 · 计数` 组头 + 行列表。 */
      const group = (key, title, count, rows) =>
        h(
          'section',
          { key, className: 'tscm-group' },
          h(
            'div',
            { className: 'tscm-group__head' },
            h('span', { className: 'tscm-group__dot' }),
            h('span', { className: 'tscm-group__title' }, title),
            count ? h('span', { className: 'tscm-group__count' }, count) : null,
          ),
          h('div', { className: 'tscm-group__rows' }, rows),
        )

      const list = rules?.rules ?? []
      const ruleRows =
        list.length === 0
          ? [
              h(
                'div',
                { key: 'empty', className: 'tscm-empty' },
                '还没有规则。展开下面的 JSON 粘贴保存，或直接编辑规则文件。',
              ),
            ]
          : list.map((rule) =>
              h(
                'div',
                { key: rule.id, className: 'tscm-row' },
                h(
                  'div',
                  { className: 'tscm-row__label' },
                  h('code', { className: 'tscm-row__name' }, rule.id),
                  h(
                    'span',
                    { className: 'tscm-row__hint' },
                    `${rule.trigger ?? 'any'} · ${(rule.workspaces ?? []).length === 0 ? '全域' : (rule.workspaces ?? []).join(', ')} · P${rule.priority}`,
                  ),
                ),
                h(
                  'div',
                  { className: 'tscm-row__control' },
                  h(Switch, {
                    checked: rule.enabled === true,
                    disabled: busy === `rule:${rule.id}`,
                    onChange: (checked) => toggleRule(rule.id, checked),
                  }),
                ),
              ),
            )

      return h(
        'section',
        { className: 'tscm-set' },

        /* --- 页头：标题 + 说明 + 状态 ---------------------------------- */
        h(
          'header',
          { className: 'tscm-set__head' },
          h(
            'div',
            { className: 'tscm-set__heading' },
            h('h1', { className: 'tscm-set__title' }, '提示词增强'),
            h(
              'p',
              { className: 'tscm-set__lead' },
              '输入框右侧的小鲸鱼会把当前草稿交给模型改写（只润色、精简或结构化，不新增需求）；提示词规则在提交时按触发条件追加到你这条消息的末尾。',
            ),
          ),
          h(
            'div',
            { className: 'tscm-set__actions' },
            h('span', { className: `tscm-badge${off ? ' tscm-badge--off' : ''}` }, off ? '已关闭' : '生效中'),
            h(
              'button',
              {
                type: 'button',
                className: 'tscm-btn tscm-btn--ghost',
                disabled: loading,
                onClick: refresh,
                title: '重新读取规则文件与状态',
              },
              loading ? '刷新中…' : '重新读取',
            ),
          ),
        ),

        note === null ? null : h('div', { className: `tscm-toast tscm-toast--${note.tone}`, role: 'status' }, note.text),

        /* --- 一、一键优化 ---------------------------------------------- */
        group(
          'optimize',
          '一键优化',
          optimizeAvailable ? '可用' : 'llm 不可用',
          [
            row(
              'opt-enabled',
              '一键优化',
              h(Switch, {
                checked: !off,
                disabled,
                label: off ? '关闭（追加与优化都停用）' : '开启',
                onChange: (checked) => patch({ enabled: checked }, checked ? '已开启' : '已关闭'),
              }),
              '关闭后鲸鱼按钮会灰掉，规则追加也一并停用',
            ),
            row(
              'opt-mode',
              '优化模式',
              h(Select, {
                value: optimize.mode ?? 'enhance',
                disabled,
                options: [
                  { value: 'enhance', label: labelOfMode('enhance') },
                  { value: 'polish', label: labelOfMode('polish') },
                  { value: 'tighten', label: labelOfMode('tighten') },
                  { value: 'structure', label: labelOfMode('structure') },
                ],
                onChange: (value) => patch({ optimize: { mode: value } }, `优化模式已改为「${labelOfMode(value)}」`),
              }),
              '润色保持原意；精简压字数；结构化按任务重排段落',
            ),
            row(
              'opt-model',
              '优化模型',
              h(
                'div',
                { className: 'tscm-row__control' },
                h(
                  'span',
                  { className: 'tscm-mono' },
                  optimize.model === null
                    ? '跟随当前会话默认模型'
                    : `${optimize.model.provider} / ${optimize.model.model}`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'tscm-btn tscm-btn--ghost',
                    disabled,
                    onClick: () =>
                      patch(
                        { optimize: { model: optimize.model === null ? { provider: '', model: '' } : null } },
                        optimize.model === null
                          ? '已切到自定义模型（请在 profile patch 里填写 provider/model）'
                          : '已切回会话默认模型',
                      ),
                    title: '自定义模型在 profile 的 dsh-tsc-max 行里配置 optimize.model',
                  },
                  optimize.model === null ? '自定义…' : '跟随会话',
                ),
              ),
              '默认跟随会话选择的模型',
            ),
            row(
              'opt-maxchars',
              '输入上限',
              h(NumberInput, {
                value: optimize.maxChars ?? 12000,
                min: 200,
                max: 200000,
                step: 1000,
                disabled,
                onChange: (value) => patch({ optimize: { maxChars: value } }, `输入上限已设为 ${value} 字`),
              }),
              '超过就只优化选中文字，不整段重排',
            ),
            row(
              'opt-maxtokens',
              '输出上限',
              h(NumberInput, {
                value: optimize.maxTokens ?? 2000,
                min: 64,
                max: 32000,
                step: 100,
                disabled,
                onChange: (value) => patch({ optimize: { maxTokens: value } }, `输出上限已设为 ${value} tokens`),
              }),
              '改写结果的 token 上限',
            ),
          ],
        ),

        /* --- 二、提示词规则 -------------------------------------------- */
        group('rules', '提示词规则', `${rulesCount} 条`, [
          row(
            'rules-file',
            '规则文件',
            h(
              'button',
              { type: 'button', className: 'tscm-link tscm-mono', onClick: () => copyPath(rules?.file ?? '') },
              rules?.file ?? '—',
            ),
            '点击复制路径；改完文件保存即热生效',
          ),
          row(
            'rules-health',
            '注入状态',
            h(
              'span',
              { className: 'tscm-mono' },
              health.preStep === true ? 'agent/pre-step 已注册' : '未注册',
            ),
            summary.injected === undefined
              ? '—'
              : `累计注入 ${summary.injected} 次 / 跳过 ${summary.skipped ?? 0} 次`,
          ),
          ...ruleRows,
          h(
            'details',
            { key: 'rules-json', className: 'tscm-details' },
            h(
              'summary',
              { className: 'tscm-details__head' },
              h('span', null, '编辑 JSON 规则'),
              h('span', { className: 'tscm-details__meta' }, dirty ? '未保存' : '已同步'),
            ),
            h(
              'div',
              { className: 'tscm-editor' },
              h('textarea', {
                className: 'tscm-input tscm-textarea',
                spellCheck: false,
                value: rulesText,
                onChange: (event) => {
                  setRulesText(event.target.value)
                  setDirty(true)
                },
              }),
              Array.isArray(rules?.errors) && rules.errors.length > 0
                ? h(
                    'ul',
                    { className: 'tscm-errors' },
                    rules.errors.slice(0, 6).map((item, index) => h('li', { key: index }, item)),
                  )
                : null,
              h(
                'div',
                { className: 'tscm-editor__actions' },
                h(
                  'button',
                  { type: 'button', className: 'tscm-btn', disabled: busy === 'rules' || !dirty, onClick: saveRules },
                  busy === 'rules' ? '保存中…' : '保存',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'tscm-btn tscm-btn--ghost',
                    disabled: busy === 'rules' || !dirty,
                    onClick: () => {
                      setRulesText(rules?.text ?? '')
                      setDirty(false)
                    },
                  },
                  '放弃改动',
                ),
              ),
            ),
          ),
        ]),

        /* --- 三、诊断 -------------------------------------------------- */
        group('diagnostics', '诊断', null, [
          row('diag-version', '插件版本', h('span', { className: 'tscm-mono' }, `${status?.plugin ?? 'dsh-TSC-MAX'} v${status?.version ?? VERSION}`)),
          row(
            'diag-routes',
            '状态路由',
            h(
              'span',
              { className: 'tscm-mono' },
              `status ${health.routes?.status === true ? '就绪' : '未挂载'} · api ${health.routes?.api === true ? '就绪' : '未挂载'}`,
            ),
          ),
          row(
            'diag-client',
            '客户端信标',
            h(
              'span',
              { className: 'tscm-mono' },
              lastSeen === null ? '尚未收到' : `${lastSeen.stage ?? 'hello'} · ${lastSeen.at ?? ''}`,
            ),
            '浏览器加载过本插件才会出现',
          ),
          row(
            'diag-reset',
            '页面内配置',
            h(
              'button',
              { type: 'button', className: 'tscm-btn tscm-btn--ghost', disabled: busy === 'reset', onClick: resetConfig },
              '清除',
            ),
            '回到 profile 默认值',
          ),
        ]),
      )
    }

    /* ------------------------------------------------------------------ */
    /* CSS                                                                */
    /* ------------------------------------------------------------------ */

    const CSS = `
.tscm-whale { display: block; flex: none; }
.tscm-seat { display: inline-flex; align-items: center; gap: 8px; }
.tscm-whale-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; padding: 0;
  border: 0; border-radius: 8px; background: transparent; cursor: pointer;
  /* 图1 的实际取样色（#526AA8）：不重新上色。跟随主题就把它改成 var(--dsw-alias-label-secondary) */
  --tscm-whale-color: #526AA8;
  color: var(--tscm-whale-color, var(--dsw-alias-label-secondary, #6b7280));
  transition: background .15s ease, color .15s ease, transform .15s ease;
}
.tscm-whale-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.14)); color: var(--dsw-alias-brand-primary, #3b82f6); transform: translateY(-1px); }
.tscm-whale-btn:active:not(:disabled) { transform: translateY(0); }
.tscm-whale-btn:disabled { cursor: default; opacity: .38; }
.tscm-whale-btn--busy { color: var(--dsw-alias-brand-primary, #3b82f6); }
.tscm-whale-btn--error { color: var(--dsw-alias-state-error-primary, #ef4444); }
.tscm-whale-btn--busy .tscm-whale { animation: tscm-bob 1s ease-in-out infinite; }
@keyframes tscm-bob { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-2px) } }
@media (prefers-reduced-motion: reduce) { .tscm-whale-btn--busy .tscm-whale { animation: none } }

.tscm-chip {
  max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.2)); background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280); border-radius: 999px; padding: 1px 8px;
  font-size: 10.5px; line-height: 16px; cursor: pointer;
}
.tscm-chip:hover { color: var(--dsw-alias-label-primary, #111827); background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); }
.tscm-chip--note { cursor: default; }
.tscm-chip--error { color: var(--dsw-alias-state-error-primary, #ef4444); border-color: currentColor; }
.tscm-chip--done { color: var(--dsw-alias-state-success-primary, #22c55e); border-color: currentColor; }

/* 侧栏导航图标：settings.section.icon 的 ownerProps 只有 size/active。 */
.tscm-navicon { display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-navicon--active { color: var(--dsw-alias-brand-primary, #3b82f6); }

/* ---- 设置页主体：与 DSH 自带设置页同一套骨架 ---------------------------- */
.tscm-set { display: flex; flex-direction: column; gap: 20px; max-width: 780px; padding: 2px 0 28px; color: var(--dsw-alias-label-primary, #111827); }
.tscm-set__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.tscm-set__heading { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.tscm-set__title { margin: 0; font-size: 17px; font-weight: 600; line-height: 1.4; }
.tscm-set__lead { margin: 0; max-width: 560px; font-size: 12px; line-height: 1.7; color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-set__actions { display: flex; align-items: center; gap: 8px; flex: none; }

.tscm-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; color: var(--dsw-alias-state-success-primary, #22c55e); border: 1px solid currentColor; white-space: nowrap; }
.tscm-badge--off { color: var(--dsw-alias-label-secondary, #6b7280); }

.tscm-group { display: flex; flex-direction: column; gap: 8px; }
.tscm-group__head { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-group__dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary, #f59e0b); flex: none; }
.tscm-group__title { font-weight: 500; }
.tscm-group__count { color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-group__rows {
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.18)); border-radius: 12px; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1, transparent);
}

.tscm-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 9px 14px; min-height: 42px; box-sizing: border-box; }
.tscm-row + .tscm-row { border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.12)); }
.tscm-row__label { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tscm-row__name { font-size: 12.5px; color: var(--dsw-alias-label-primary, #111827); }
.tscm-row__hint { font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-row__control { display: flex; align-items: center; gap: 8px; flex: none; }

.tscm-details { border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.12)); }
.tscm-details__head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 9px 14px; min-height: 42px; box-sizing: border-box; cursor: pointer; font-size: 12.5px; list-style: none; }
.tscm-details__head::-webkit-details-marker { display: none; }
.tscm-details__meta { font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-editor { display: flex; flex-direction: column; gap: 8px; padding: 0 14px 12px; }

.tscm-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }

.tscm-switch { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; }
.tscm-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
.tscm-switch__track { position: relative; width: 30px; height: 17px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,.3)); transition: background .16s ease; }
.tscm-switch__dot { position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%; background: #fff; transition: transform .16s ease; box-shadow: 0 1px 2px rgba(0,0,0,.2); }
.tscm-switch input:checked + .tscm-switch__track { background: var(--dsw-alias-brand-primary, #3b82f6); }
.tscm-switch input:checked + .tscm-switch__track .tscm-switch__dot { transform: translateX(13px); }
.tscm-switch__label { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-switch--disabled { opacity: .55; cursor: default; }

.tscm-input { border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24)); border-radius: 8px; background: var(--dsw-alias-bg-layer-2, transparent); color: inherit; font-size: 12px; padding: 4px 8px; font-family: inherit; }
.tscm-input:focus { outline: 2px solid var(--dsw-alias-brand-primary, #3b82f6); outline-offset: 1px; }
.tscm-input--num { width: 100px; text-align: right; }
.tscm-select { min-width: 170px; }
.tscm-textarea { width: 100%; min-height: 190px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; line-height: 1.55; padding: 8px 10px; box-sizing: border-box; }

.tscm-editor__actions { display: flex; gap: 8px; }

.tscm-btn { border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24)); background: var(--dsw-alias-bg-layer-2, transparent); color: inherit; border-radius: 8px; padding: 4px 10px; font-size: 11.5px; cursor: pointer; font-family: inherit; }
.tscm-btn:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary, #3b82f6); color: var(--dsw-alias-brand-primary, #3b82f6); }
.tscm-btn:disabled { opacity: .5; cursor: default; }
.tscm-btn--ghost { background: transparent; }

.tscm-empty { padding: 10px 14px; margin: 0; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #6b7280); }
.tscm-errors { margin: 0; padding-left: 18px; font-size: 11px; color: var(--dsw-alias-state-error-primary, #ef4444); }
.tscm-toast { font-size: 11.5px; border-radius: 8px; padding: 6px 10px; border: 1px solid currentColor; }
.tscm-toast--ok { color: var(--dsw-alias-state-success-primary, #22c55e); }
.tscm-toast--warn { color: var(--dsw-alias-state-warn-primary, #f59e0b); }
.tscm-toast--error { color: var(--dsw-alias-state-error-primary, #ef4444); }
.tscm-link { border: 0; background: transparent; color: var(--dsw-alias-brand-primary, #3b82f6); font-size: 11.5px; cursor: pointer; padding: 0; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

    /* ------------------------------------------------------------------ */
    /* 输入框图标尺寸轴（v3.5.0）                                          */
    /* ------------------------------------------------------------------ */

    /**
     * 输入框那排图标的统一尺寸轴：图标 20px、次级按钮热区 32px，发送主按钮
     * 保持宿主的 34px。锚点只用宿主公开的稳定属性（data-composer-card 与
     * button[aria-haspopup="listbox"] / button[aria-busy]），class 名是 CSS
     * Modules 哈希，不能选。宿主改结构时最坏退化为「不放大」，不影响功能。
     */
    const COMPOSER_SCALE_CSS = `
[data-composer-card] {
  --tscm-icon-size: 20px;
  --tscm-hit-size: 32px;
}
[data-composer-card] button[aria-haspopup="listbox"],
[data-composer-card] button[aria-busy] {
  min-width: var(--tscm-hit-size);
  min-height: var(--tscm-hit-size);
}
[data-composer-card] button[aria-haspopup="listbox"] svg,
[data-composer-card] button[aria-busy] svg {
  width: var(--tscm-icon-size);
  height: var(--tscm-icon-size);
}
/* 鲸鱼不吃 20px 这条轴：官方图形细节多（眼、腹线），20px 会糊；34px 按钮装得下 22px */
[data-composer-card] .tscm-whale-btn svg {
  width: 22px;
  height: 22px;
}
[data-composer-card] div:has(> div > button[aria-haspopup="listbox"]) button > svg {
  width: var(--tscm-icon-size);
  height: var(--tscm-icon-size);
}
[data-composer-card] div:has(> div > button[aria-haspopup="listbox"]) button:has(> svg) {
  min-width: var(--tscm-hit-size);
  min-height: var(--tscm-hit-size);
}
`

    /* ------------------------------------------------------------------ */
    /* apply                                                              */
    /* ------------------------------------------------------------------ */

    function apply(ctx) {
      let stage = 'effect'
      beacon('apply', stage)
      try {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = NS
          style.textContent = `${CSS}\n${COMPOSER_SCALE_CSS}`
          document.head.appendChild(style)
          return () => style.remove()
        }, `${NS}: 样式`)

        stage = 'register'
        beacon('apply', stage)

        /** Mount one component into `slot`, returning its disposer or undefined. */
        const mountInto = (api, slot, options, component) => {
          try {
            const dispose = api.inject(slot, () =>
              api.register({ name: slot, id: options.id ?? NS, order: options.order ?? SETTINGS_ORDER, label: options.label ?? 'dsh-TSC-MAX' }, component),
            )
            beacon('register', slot)
            console.info(`[dsh-TSC-MAX] 已挂载到 ${slot}`)
            return () => {
              try {
                dispose?.()
              } catch {
                /* 释放失败不影响下一次挂载 */
              }
            }
          } catch (error) {
            beacon('register:error', `${slot} | ${error?.message ?? error}`)
            console.error(`[dsh-TSC-MAX] 挂载到 ${slot} 失败`, error)
            return undefined
          }
        }

        /* 鲸鱼：composer 槽位（右侧优先，左侧兜底）。 */
        const mountSeat = (api) =>
          mountInto(api, SLOT, { order: 30, label: '优化提示词' }, OptimizeButton) ??
          mountInto(api, FALLBACK_SLOT, { order: 30, label: '优化提示词' }, OptimizeButton)

        /* 规则控制台：设置页的独立区块，进「插件」之后、Agent 预设之前。 */
        const mountSettings = (api) =>
          mountInto(api, SETTINGS_SLOT, { id: SETTINGS_ID, order: SETTINGS_ORDER, label: '提示词增强' }, SettingsSection)

        /* 设置页侧栏那行的小图标（不注册的话 shell 用默认插件图标）。 */
        const mountSectionIcon = (api) =>
          mountInto(api, SETTINGS_ICON_SLOT, { id: SETTINGS_ID, order: SETTINGS_ORDER, label: '设置页图标' }, SectionIcon)

        /* `slots` is a service, and a cold page may not have it yet. Probing
         * `ctx.slots` once is what made the entry disappear; ctx.inject runs the
         * mount when the service appears and again after the shell re-provisions
         * it, with the occupant disposed along with that context. */
        if (typeof ctx.inject === 'function') {
          ctx.inject(['slots'], (inner) => {
            inner.effect(() => mountSeat(inner.slots), `${NS}: 输入框入口`)
            inner.effect(() => mountSettings(inner.slots), `${NS}: 设置页`)
            inner.effect(() => mountSectionIcon(inner.slots), `${NS}: 设置页图标`)
          })
        } else if (ctx.slots) {
          ctx.effect(() => mountSeat(ctx.slots), `${NS}: 输入框入口`)
          ctx.effect(() => mountSettings(ctx.slots), `${NS}: 设置页`)
          ctx.effect(() => mountSectionIcon(ctx.slots), `${NS}: 设置页图标`)
        } else {
          beacon('slots:missing', 'ctx.slots 不可用且宿主不支持 ctx.inject')
          console.error('[dsh-TSC-MAX] slots 服务不可用，客户端未挂载')
        }

        stage = 'ready'
        beacon('apply', stage)

        /* 尺寸自证：挂载后量一次那排按钮，实测值随 beacon 回宿主。 */
        scheduleComposerMetrics()
      } catch (error) {
        // 客户端半身出问题绝不能把聊天页带崩：只留一条可查的报错。
        beacon('apply:error', `${stage} | ${error?.message ?? error}`)
        console.error('[dsh-TSC-MAX] 客户端挂载失败', error)
      }
    }

    exports.apply = apply
    exports.name = NS
    exports.version = VERSION
    /* 纯函数测试钩子：图标路径与文案处理不依赖 DOM，值得单独验。 */
    exports.internals = {
      WHALE_PARTS_LOCAL,
      WHALE_VIEWBOX,
      WHALE_TRIM_SIZE,
      shortError,
      MODE_LABELS,
      labelOfMode,
      OptimizeButton,
      SectionIcon,
      SETTINGS_ICON_SLOT,
      SettingsSection,
      Whale,
      CLIENT_CSS: CSS,
      COMPOSER_SCALE_CSS,
    }
    return module.exports
  },
})

/**
 * Run `install()` once the loader exists.
 *
 * Failure here is loud on purpose: a silent miss is indistinguishable from a
 * bundle the host never served, and that ambiguity cost a whole debugging round.
 */
function loadWhenReady(attempt = 0) {
  const loader = window.__ModuleLoader__
  if (loader && typeof loader.load === 'function') {
    beacon('loader-ready', String(attempt))
    try {
      install()
    } catch (error) {
      beacon('load:error', error?.message ?? String(error))
      console.error('[dsh-TSC-MAX] 客户端加载失败', error)
    }
    return
  }
  if (attempt >= LOADER_RETRY_LIMIT) {
    beacon('loader-missing', `waited ${LOADER_RETRY_MS * LOADER_RETRY_LIMIT}ms`)
    console.error('[dsh-TSC-MAX] 模块加载器 10s 内未就绪，客户端未安装')
    return
  }
  setTimeout(() => loadWhenReady(attempt + 1), LOADER_RETRY_MS)
}

loadWhenReady()
