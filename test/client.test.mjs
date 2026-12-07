/**
 * v3.0.0 客户端半身的契约测试。
 *
 * 客户端是 ModuleLoader 的 factory（只能 require('react')），实际渲染在浏览器里，
 * 但它的**对外契约**可以离线验证：
 *
 *   conversation.input.right / .left → 小鲸鱼按钮（OptimizeButton）
 *   settings.section                 → 规则与配置页（SettingsSection）
 *
 * 这里保护的是本轮重构最容易回归的两件事：
 *   1) 按钮必须跟草稿状态联动（空草稿 disabled、有字才可点）；
 *   2) 优化结果必须回到输入框（setDraft + persistDraft），而不是只弹个提示。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

function makeReact() {
  let cursor = 0
  const slots = new Map()
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => {
      const key = `s${cursor++}`
      if (!slots.has(key)) slots.set(key, typeof initial === 'function' ? initial() : initial)
      return [
        slots.get(key),
        (next) => {
          slots.set(key, typeof next === 'function' ? next(slots.get(key)) : next)
        },
      ]
    },
    useEffect: () => {
      cursor += 1
    },
    useRef: (initial = null) => {
      const key = `r${cursor++}`
      if (!slots.has(key)) slots.set(key, { current: initial })
      return slots.get(key)
    },
    useCallback: (fn) => fn,
  }
  return { React, reset: () => { cursor = 0 } }
}

function makeDocument() {
  return {
    createElement: () => ({ dataset: {}, textContent: '', removed: false, remove() {} }),
    head: { appendChild() {} },
  }
}

async function loadClient({ version = 0 } = {}) {
  const captured = []
  globalThis.window = { __ModuleLoader__: { load: (entry) => captured.push(entry) }, innerWidth: 1280, innerHeight: 900 }
  globalThis.document = makeDocument()
  await import(`../lib/client.js?v=${version}`)
  assert.equal(captured.length, 1)
  const entry = captured[0]
  assert.equal(entry.id, 'dsh-tsc-max')
  let react = null
  const exports = entry.factory((specifier) => {
    if (specifier === 'react') {
      react = makeReact()
      return react.React
    }
    throw new Error(`客户端只允许 require('react')，却遇到了 ${specifier}`)
  })
  return { exports, reset: () => react.reset() }
}

/** 用宿主同款形状的 ctx 跑一遍 apply；`unusable` 里的槽位会像真实宿主那样抛错。 */
function mount(exports, { unusable = [] } = {}) {
  const effects = []
  const registrations = []
  const slots = {
    inject: (slot, callback) => {
      if (unusable.includes(slot)) throw new Error(`${slot} 不可用`)
      const registration = callback()
      registrations.push({ slot, ...registration })
      return () => {}
    },
    register: (config, component) => ({ config, component, dispose: () => {} }),
  }
  const ctx = { effect: (fn, label) => { effects.push({ label, cleanup: fn() }); return () => {} } }
  ctx.inject = (deps, callback) => {
    assert.deepEqual(deps, ['slots'])
    callback({ effect: ctx.effect, slots })
  }
  exports.apply(ctx)
  return { effects, registrations }
}

/** 从渲染树里按 className 找节点（测试替身没有 DOM，只能自己走树）。 */
function findAll(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found)
    return found
  }
  if (predicate(node)) found.push(node)
  for (const child of node.children ?? []) findAll(child, predicate, found)
  return found
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

/* 优化流程里 settle() 会挂 8–9 秒的复位定时器；测试里既不需要也不想等。 */
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
function withFakeTimers() {
  globalThis.setTimeout = () => 0
  globalThis.clearTimeout = () => {}
  return () => {
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  }
}

test('factory exports apply/name/version and the debug internals', async () => {
  const { exports } = await loadClient({ version: 101 })
  assert.equal(typeof exports.apply, 'function')
  assert.equal(typeof exports.name, 'string')
  assert.equal(exports.name, 'dsh-tsc-max')
  assert.match(exports.version, /^\d+\.\d+\.\d+$/)
  for (const key of ['Whale', 'OptimizeButton', 'SettingsSection', 'shortError', 'MODE_LABELS']) {
    assert.ok(exports.internals[key], `internals 应该有 ${key}`)
  }
})

test('apply mounts the whale button in the composer and the console in settings', async () => {
  const { exports } = await loadClient({ version: 102 })
  const { registrations } = mount(exports)

  const seat = registrations.find((entry) => entry.slot === 'conversation.input.right')
  assert.ok(seat, '小鲸鱼要挂在输入框右侧槽位')
  assert.equal(seat.config.id, 'dsh-tsc-max')

  const settings = registrations.find((entry) => entry.slot === 'settings.section')
  assert.ok(settings, '规则与配置要挂在设置页')
  assert.equal(settings.config.id, 'dsh-tsc-max')
  assert.equal(settings.config.order, 16)
  assert.ok(settings.config.label, '设置页条目要有名字')
})

test('a busy right seat falls back to the left seat instead of vanishing', async () => {
  const { exports } = await loadClient({ version: 103 })
  const { registrations } = mount(exports, { unusable: ['conversation.input.right'] })

  assert.equal(registrations.some((entry) => entry.slot === 'conversation.input.right'), false)
  assert.ok(
    registrations.some((entry) => entry.slot === 'conversation.input.left'),
    '右侧被占时应该退到左侧，而不是整个按钮消失',
  )
  assert.ok(registrations.some((entry) => entry.slot === 'settings.section'))
})

function renderButton(internals, { draft, actions }) {
  const props = {
    useInput: (selector) => selector({ draft, phase: 'idle', rev: 1 }),
    inputActions: actions,
  }
  return { node: internals.OptimizeButton(props), props }
}

test('the whale stays hidden while the composer is empty and shows up once there is text', async () => {
  const { exports, reset } = await loadClient({ version: 120 })
  const internals = exports.internals

  reset()
  const empty = renderButton(internals, { draft: '   ', actions: {} })
  assert.equal(empty.node, null, '空内容不该渲染图标（不是灰按钮）')

  reset()
  const typed = renderButton(internals, { draft: '帮我改个错字', actions: {} })
  const typedButton = findAll(typed.node, (node) => node.type === 'button')[0]
  assert.equal(typedButton.props.disabled, false)
  assert.match(typedButton.props.title, /一键优化/)
})

test('two clicks on a slow request only start one optimize call', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  let calls = 0
  let release = null
  globalThis.fetch = (url) => {
    if (!String(url).endsWith('/dsh-tsc-max/api/optimize')) {
      return Promise.resolve({ ok: false, status: 404, async json() { return { ok: false } } })
    }
    calls += 1
    return new Promise((resolve) => {
      release = () =>
        resolve({ ok: true, status: 200, async json() { return { ok: true, text: '改好的句子' } } })
    })
  }
  try {
    const { exports, reset } = await loadClient({ version: 121 })
    const actions = { setDraft: () => {}, persistDraft: () => {} }
    reset()
    const view = renderButton(exports.internals, { draft: '改一下这句话', actions })
    const button = findAll(view.node, (node) => node.type === 'button')[0]

    const first = button.props.onClick()
    await button.props.onClick() // 第二次点击必须被 busyRef 当场拦下
    assert.equal(calls, 1, '双击只能发出一次请求')

    release()
    await first
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('each click carries a requestId so the server can dedupe', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/dsh-tsc-max/api/optimize')) bodies.push(JSON.parse(init.body))
    return { ok: true, status: 200, async json() { return { ok: true, text: '改好的句子。' } } }
  }
  try {
    const { exports, reset } = await loadClient({ version: 122 })
    const actions = { setDraft: () => {}, persistDraft: () => {} }
    reset()
    const view = renderButton(exports.internals, { draft: '改一下这句话', actions })
    await findAll(view.node, (node) => node.type === 'button')[0].props.onClick()
    assert.equal(bodies.length, 1)
    assert.match(String(bodies[0].requestId), /^[0-9a-f-]{8,}$|^opt-/, '每次点击都要带 requestId')
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('after a success the compare chip swaps drafts and the restore chip brings the original back', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, async json() { return { ok: true, text: '优化后的句子' } } })
  try {
    const { exports, reset } = await loadClient({ version: 123 })
    const written = []
    const actions = { setDraft: (value) => written.push(value), persistDraft: () => written.push('persist') }
    reset()
    const view = renderButton(exports.internals, { draft: '原始句子', actions })
    await findAll(view.node, (node) => node.type === 'button')[0].props.onClick()
    assert.deepEqual(written, ['优化后的句子', 'persist'], '成功时把优化结果写回输入框')

    reset() // hook cells 按 cursor 下标对齐，重渲染前必须把 cursor 归零
    const succeeded = renderButton(exports.internals, { draft: '优化后的句子', actions }).node
    const chips = findAll(succeeded, (node) => String(node.props?.className ?? '').includes('tscm-chip'))
    const compare = chips.find((node) => textOf(node) === '对比原文')
    const restore = chips.find((node) => textOf(node) === '还原')
    assert.ok(compare, '成功后可对比原文')
    assert.ok(restore, '成功后可还原')

    written.length = 0
    compare.props.onClick()
    assert.deepEqual(written, ['原始句子', 'persist'], '对比 = 在输入框里切回原文')

    written.length = 0
    reset()
    const back = findAll(
      renderButton(exports.internals, { draft: '原始句子', actions }).node,
      (node) => String(node.props?.className ?? '').includes('tscm-chip'),
    )
    const restoreAgain = back.find((node) => textOf(node) === '还原')
    assert.ok(restoreAgain, '切到原文后仍能还原')
    restoreAgain.props.onClick()
    assert.deepEqual(written, ['原始句子', 'persist'])

    reset()
    const closed = renderButton(exports.internals, { draft: '原始句子', actions }).node
    assert.equal(
      findAll(
        closed,
        (node) => node.type === 'button' && String(node.props?.className ?? '').includes('tscm-chip'),
      ).length,
      0,
      '还原后对比/还原按钮收起',
    )
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('a failed optimize keeps the draft and offers a retry', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 502, async json() { return { ok: false, error: '上游超时（90s）' } } })
  try {
    const { exports, reset } = await loadClient({ version: 124 })
    const written = []
    const actions = { setDraft: (value) => written.push(value), persistDraft: () => written.push('persist') }
    reset()
    const view = renderButton(exports.internals, { draft: '原文', actions })
    await findAll(view.node, (node) => node.type === 'button')[0].props.onClick()
    assert.deepEqual(written, [], '失败绝不能动用户草稿')

    reset()
    const failed = renderButton(exports.internals, { draft: '原文', actions }).node
    const button = findAll(failed, (node) => node.type === 'button')[0]
    assert.match(button.props.title, /重试/)
    assert.match(textOf(failed), /上游超时/)
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('clicking writes the optimized text back into the composer', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body) })
    return { ok: true, status: 200, async json() { return { ok: true, text: '请帮我改写这句话。', model: { provider: 'p', model: 'm' } } } }
  }
  try {
    const { exports, reset } = await loadClient({ version: 105 })
    const written = []
    const actions = { setDraft: (value) => written.push(value), persistDraft: () => written.push('persist') }
    reset()
    const view = renderButton(exports.internals, { draft: '把这句话改一下', actions })
    const button = findAll(view.node, (node) => node.type === 'button')[0]
    await button.props.onClick()

    const optimizeCalls = bodies.filter((entry) => entry.url.endsWith('/dsh-tsc-max/api/optimize'))
    assert.equal(optimizeCalls.length, 1)
    assert.equal(optimizeCalls[0].body.text, '把这句话改一下')
    assert.deepEqual(written, ['请帮我改写这句话。', 'persist'])

    reset()
    const after = renderButton(exports.internals, { draft: '请帮我改写这句话。', actions })
    assert.match(textOf(after.node), /已优化/)
    assert.ok(findAll(after.node, (node) => String(node.props?.className ?? '').includes('tscm-chip--done')).length > 0)
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('an unchanged answer never overwrites the draft', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, async json() { return { ok: true, text: '一样的话' } } })
  try {
    const { exports, reset } = await loadClient({ version: 106 })
    const written = []
    const actions = { setDraft: (value) => written.push(value), persistDraft: () => written.push('persist') }
    reset()
    const view = renderButton(exports.internals, { draft: '一样的话', actions })
    await findAll(view.node, (node) => node.type === 'button')[0].props.onClick()
    assert.deepEqual(written, [])
    reset()
    assert.match(textOf(renderButton(exports.internals, { draft: '一样的话', actions }).node), /最佳表述/)
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('a failed request surfaces the server message and keeps the draft intact', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 502, async json() { return { ok: false, error: '上游超时（90s）' } } })
  try {
    const { exports, reset } = await loadClient({ version: 107 })
    const written = []
    const actions = { setDraft: (value) => written.push(value), persistDraft: () => written.push('persist') }
    reset()
    const view = renderButton(exports.internals, { draft: '原文', actions })
    await findAll(view.node, (node) => node.type === 'button')[0].props.onClick()

    assert.deepEqual(written, [])
    reset()
    assert.match(textOf(renderButton(exports.internals, { draft: '原文', actions }).node), /上游超时|优化失败/)
    reset()
    const after = renderButton(exports.internals, { draft: '原文', actions })
    assert.match(textOf(after.node), /上游超时/)
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('a host without setDraft gets an explicit message instead of a silent no-op', async () => {
  const restoreTimers = withFakeTimers()
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200, async json() { return { ok: true, text: '优化后的文字' } } })
  try {
    const { exports, reset } = await loadClient({ version: 108 })
    reset()
    const view = renderButton(exports.internals, { draft: '原文', actions: {} })
    await findAll(view.node, (node) => node.type === 'button')[0].props.onClick()
    reset()
    assert.match(textOf(renderButton(exports.internals, { draft: '原文', actions: {} }).node), /setDraft/)
  } finally {
    globalThis.fetch = realFetch
    restoreTimers()
  }
})

test('the whale glyph is one official path at every size', async () => {
  const { exports } = await loadClient({ version: 109 })
  const { Whale, WHALE_TRIM_SIZE } = exports.internals
  assert.equal(WHALE_TRIM_SIZE, 22)

  for (const size of [14, 18, 22, 32]) {
    const glyph = Whale({ size })
    assert.equal(glyph.props.width, size, `${size}px 的单元宽度`)
    const paths = findAll(glyph, (node) => node.type === 'path')
    assert.equal(paths.length, 1, '官方鲸鱼是一条 evenodd 路径，不再分档')
    assert.equal(paths[0].props.fillRule, 'evenodd')
    assert.ok(paths[0].props.d.startsWith('M22.9168'), '画的是官方 FishLogo')
  }
})

test('shortError trims runaway provider messages', async () => {
  const { exports } = await loadClient({ version: 110 })
  const { shortError } = exports.internals
  assert.equal(shortError('短消息'), '短消息')
  const long = 'x'.repeat(400)
  const trimmed = shortError(long)
  assert.ok(trimmed.length <= 121)
  assert.match(trimmed, /…$/)
})

test('the whale defaults to the 22px detail glyph inside a 34px button', async () => {
  const { exports } = await loadClient({ version: 111 })
  const { Whale, CLIENT_CSS } = exports.internals

  const byDefault = Whale()
  assert.equal(byDefault.props.width, 22)
  assert.equal(byDefault.props.height, 22)
  // v3.6.0：官方图形一条路径画完（眼与腹鳍是路径自带的负空间）
  assert.equal(findAll(byDefault, (node) => node.type === 'path').length, 1)
  // 图1 的取样色挂在按钮上，可用变量覆盖回主题色
  assert.match(CLIENT_CSS, /--tscm-whale-color: #526AA8/)

  // 输入框里的落点：v3.5.0 起鲸鱼与宿主发送键同为 34px 命中区（v3.3.0 是 32）
  assert.match(CLIENT_CSS, /\.tscm-whale-btn \{[^}]*width: 34px/s)
  assert.match(CLIENT_CSS, /\.tscm-seat \{[^}]*gap: 8px/s)
})

test('the composer icon axis pins 20px glyphs inside 32px hit areas', async () => {
  const { exports } = await loadClient({ version: 1 })
  const { COMPOSER_SCALE_CSS } = exports.internals

  assert.equal(typeof COMPOSER_SCALE_CSS, 'string')
  // 只有两个尺寸轴变量：图标 20px、次级热区 32px
  assert.match(COMPOSER_SCALE_CSS, /--tscm-icon-size: 20px/)
  assert.match(COMPOSER_SCALE_CSS, /--tscm-hit-size: 32px/)
  // 三个具名目标：加号（aria-haspopup）、发送（aria-busy）、我们自己的鲸鱼
  assert.match(COMPOSER_SCALE_CSS, /button\[aria-haspopup="listbox"\] svg/)
  assert.match(COMPOSER_SCALE_CSS, /button\[aria-busy\] svg/)
  assert.match(COMPOSER_SCALE_CSS, /\.tscm-whale-btn svg/)
  // 同排席位里的插件按钮靠 :has() 结构定位，宿主改结构时退化为不放大
  assert.match(COMPOSER_SCALE_CSS, /div:has\(> div > button\[aria-haspopup="listbox"\]\) button > svg/)
  // 发送主按钮保持宿主 34px：只给 min-*，不给固定 width
  assert.doesNotMatch(COMPOSER_SCALE_CSS, /width: 34px/)
})

test('the icon axis is appended to the injected stylesheet, not a second one', async () => {
  const { exports } = await loadClient({ version: 2 })
  const { CLIENT_CSS, COMPOSER_SCALE_CSS } = exports.internals
  assert.ok(CLIENT_CSS.includes('--tscm-icon-size') === false)
  assert.ok(COMPOSER_SCALE_CSS.includes('data-composer-card'))
  assert.ok(COMPOSER_SCALE_CSS.length < CLIENT_CSS.length)
})
