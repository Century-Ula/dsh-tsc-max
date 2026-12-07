import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createRulesApi, readBody, toggleRuleInText, validateRulesDocument, writeRulesText } from '../lib/api.js'

const RULES = {
  version: 1,
  enabled: true,
  rules: [
    {
      id: 'json-out',
      text: '始终输出合法 JSON。',
      trigger: { mode: 'always' },
      scope: {},
      dedupe: 'once',
    },
    {
      id: 'noop',
      enabled: false,
      text: '这条不生效。',
      trigger: { mode: 'any', keywords: ['测试'] },
    },
  ],
}

class FakeRequest extends EventEmitter {
  constructor(method = 'GET') {
    super()
    this.method = method
  }
  destroy() {
    this.destroyed = true
  }
  feed(text) {
    if (text !== undefined) this.emit('data', Buffer.from(text, 'utf8'))
    this.emit('end')
  }
}

class FakeResponse {
  constructor() {
    this.status = 0
    this.headers = null
    this.body = ''
  }
  writeHead(status, headers) {
    this.status = status
    this.headers = headers
  }
  end(body) {
    this.body = body ?? ''
  }
  json() {
    return JSON.parse(this.body)
  }
}

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-max-api-'))
  return { dir, file: path.join(dir, 'tsc-max', 'rules.json') }
}

function call(api, routePath, { method = 'GET', body } = {}) {
  const req = new FakeRequest(method)
  const res = new FakeResponse()
  const promise = api.routes[routePath](req, res)
  if (method !== 'GET') req.feed(body === undefined ? '' : JSON.stringify(body))
  return promise.then((result) => ({ result, req, res }))
}

test('validateRulesDocument accepts a rules document and reports rule count', () => {
  const report = validateRulesDocument(JSON.stringify(RULES))
  assert.equal(report.ok, true)
  assert.equal(report.count, 2)
  assert.equal(report.disabled, 1)
  assert.equal(report.rules[0].id, 'json-out')
  assert.equal(report.rules[0].enabled, true)
  assert.deepEqual(report.errors, [])
})

test('validateRulesDocument rejects broken shapes with a sentence', () => {
  assert.equal(validateRulesDocument('{ nope').ok, false)
  assert.match(validateRulesDocument('{ nope').error, /不是合法 JSON/)
  assert.equal(validateRulesDocument('[]').ok, false)
  assert.match(validateRulesDocument('[]').error, /顶层必须是 JSON 对象/)
  assert.equal(validateRulesDocument('{"version":1}').ok, false)
  assert.match(validateRulesDocument('{"version":1}').error, /缺少 rules 数组/)
})

test('validateRulesDocument keeps a bad rule as an error but not a failure', () => {
  const report = validateRulesDocument(JSON.stringify({ rules: [{ id: 'BAD ID', text: 'x' }] }))
  assert.equal(report.ok, true)
  assert.equal(report.count, 0)
  assert.equal(report.errors.length, 1)
  assert.match(report.errors[0], /BAD ID|id 缺失/)
})

test('readBody gathers the stream and stops on an oversized body', async () => {
  const req = new FakeRequest('POST')
  const promise = readBody(req, 8)
  req.feed('12345678901')
  const result = await promise
  assert.equal(result.ok, false)
  assert.match(result.error, /请求体过大/)
})

test('writeRulesText writes atomically and keeps a backup', () => {
  const { dir, file } = makeWorkspace()
  const first = writeRulesText(file, '{"rules":[]}\n')
  assert.equal(first.ok, true)
  assert.equal(fs.readFileSync(file, 'utf8'), '{"rules":[]}\n')
  const second = writeRulesText(file, '{"rules":[{"id":"a","text":"bbb"}]}\n')
  assert.equal(second.ok, true)
  assert.equal(typeof second.backup, 'string')
  assert.equal(fs.readFileSync(second.backup, 'utf8'), '{"rules":[]}\n')
  const leftovers = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
  assert.equal(fs.readFileSync(file, 'utf8'), '{"rules":[{"id":"a","text":"bbb"}]}\n')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('toggleRuleInText flips one flag and rejects unknown ids', () => {
  const text = JSON.stringify(RULES, null, 2)
  const on = toggleRuleInText(text, 'noop', true)
  assert.equal(on.ok, true)
  assert.equal(JSON.parse(on.text).rules[1].enabled, true)
  assert.equal(JSON.parse(on.text).rules[0].enabled, undefined)
  const off = toggleRuleInText(text, 'json-out', false)
  assert.equal(JSON.parse(off.text).rules[0].enabled, false)
  const missing = toggleRuleInText(text, 'ghost', true)
  assert.equal(missing.ok, false)
  assert.match(missing.error, /没有 id 为 ghost 的规则/)
  assert.equal(toggleRuleInText('{bad', 'x', true).ok, false)
})

test('GET /rules reports a missing file without failing', async () => {
  const { dir, file } = makeWorkspace()
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: file }), log: () => {} })
  const { result, res } = await call(api, '/dsh-tsc-max/api/rules')
  assert.equal(result.status, 200)
  assert.equal(result.payload.ok, true)
  assert.equal(result.payload.exists, false)
  assert.equal(result.payload.revision, 'missing')
  assert.deepEqual(result.payload.rules, [])
  assert.equal(res.status, 0, 'route handlers answer {status, payload}; mount() is what writes')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('mount() writes the JSON answer onto the real response', async () => {
  const { dir, file } = makeWorkspace()
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: file }), log: () => {} })
  const routes = new Map()
  api.mount({
    register: (route) => {
      routes.set(route.path, route.handler)
      return () => {}
    },
  })
  assert.deepEqual([...routes.keys()].sort(), [
    '/dsh-tsc-max/api/client-hello',
    '/dsh-tsc-max/api/config',
    '/dsh-tsc-max/api/optimize',
    '/dsh-tsc-max/api/rules',
    '/dsh-tsc-max/api/rules/toggle',
  ])
  const handler = routes.get('/dsh-tsc-max/api/rules')
  const req = new FakeRequest('GET')
  const res = new FakeResponse()
  handler(req, res)
  req.feed()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(res.status, 200)
  assert.match(res.headers['content-type'], /application\/json/)
  assert.equal(res.json().exists, false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('PUT /rules saves { text } and answers the reloaded document', async () => {
  const { dir, file } = makeWorkspace()
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: file }), log: () => {} })
  const { result } = await call(api, '/dsh-tsc-max/api/rules', {
    method: 'PUT',
    body: { text: JSON.stringify(RULES, null, 2) },
  })
  assert.equal(result.status, 200)
  assert.equal(result.payload.ok, true)
  assert.equal(result.payload.exists, true)
  assert.equal(result.payload.count, 2)
  assert.equal(result.payload.rules.length, 2)
  assert.notEqual(result.payload.revision, 'missing')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).rules.length, 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('PUT /rules accepts a rules object and pretty-prints it', async () => {
  const { dir, file } = makeWorkspace()
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: file }), log: () => {} })
  const { result } = await call(api, '/dsh-tsc-max/api/rules', { method: 'PUT', body: { rules: RULES.rules } })
  assert.equal(result.status, 200)
  const written = fs.readFileSync(file, 'utf8')
  assert.match(written, /"rules": \[/)
  assert.equal(JSON.parse(written).rules.length, 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('PUT /rules refuses invalid JSON and an empty body verbatim', async () => {
  const { dir, file } = makeWorkspace()
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: file }), log: () => {} })
  const broken = await call(api, '/dsh-tsc-max/api/rules', { method: 'PUT', body: { text: '{oops' } })
  assert.equal(broken.result.status, 400)
  assert.equal(broken.result.payload.ok, false)
  assert.match(broken.result.payload.error, /不是合法 JSON/)
  assert.equal(fs.existsSync(file), false)
  const shape = await call(api, '/dsh-tsc-max/api/rules', { method: 'PUT', body: { something: 1 } })
  assert.equal(shape.result.status, 400)
  assert.match(shape.result.payload.error, /请求体应为/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('POST /rules/toggle flips the flag on disk', async () => {
  const { dir, file } = makeWorkspace()
  writeRulesText(file, JSON.stringify(RULES, null, 2))
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: file }), log: () => {} })
  const { result } = await call(api, '/dsh-tsc-max/api/rules/toggle', { method: 'POST', body: { id: 'noop', enabled: true } })
  assert.equal(result.status, 200)
  assert.equal(result.payload.ok, true)
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(doc.rules.find((rule) => rule.id === 'noop').enabled, true)
  const missing = await call(api, '/dsh-tsc-max/api/rules/toggle', { method: 'POST', body: { id: 'ghost', enabled: true } })
  assert.equal(missing.result.status, 400)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('POST /client-hello records what the browser reported', async () => {
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: 'nope' }), log: () => {} })
  assert.equal(api.state.clientSeen, null)
  const { result } = await call(api, '/dsh-tsc-max/api/client-hello', { method: 'POST', body: { version: '2.1.0' } })
  assert.equal(result.status, 200)
  assert.equal(api.state.clientSeen.version, '2.1.0')
  assert.match(api.state.clientSeen.at, /^\d{4}-/)
})

test('the wrong method is a 405, not an exception', async () => {
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: 'nope' }), log: () => {} })
  const listed = api.routes['/dsh-tsc-max/api/rules']
  const req = new FakeRequest('DELETE')
  const res = new FakeResponse()
  const result = await listed(req, res)
  assert.equal(result.status, 405)
  assert.match(result.payload.error, /只支持/)
})

test('mount() survives a server that refuses duplicate routes', () => {
  const api = createRulesApi({ currentConfig: () => ({ rulesPath: 'nope' }), log: () => {} })
  const registered = []
  const server = {
    register(route) {
      if (registered.length === 1) throw new Error('duplicate')
      registered.push(route)
      return () => {}
    },
  }
  const dispose = api.mount(server)
  assert.equal(registered.length, 1)
  assert.equal(typeof dispose, 'function')
  assert.doesNotThrow(() => dispose())
})

/* -------------------------------------------------------------------------- */
/* v3.0.0: the whale route and the settings page's config route               */
/* -------------------------------------------------------------------------- */

const optimizingConfig = () => ({
  enabled: true,
  rulesPath: '/nonexistent/rules.json',
  optimize: { mode: 'polish', maxChars: 12000, temperature: 0.3, maxTokens: 2000, timeoutMs: 90000, model: null },
})

test('POST /optimize answers the rewritten draft', async () => {
  const api = createRulesApi({
    currentConfig: optimizingConfig,
    log: () => {},
    optimize: {
      optimize: async ({ text, mode }) => ({
        text: `${text}（已润色）`,
        mode: mode ?? 'polish',
        model: { provider: 'deepseek-account', model: 'deepseek-flash', source: 'session' },
        chars: { before: text.length, after: text.length + 5 },
        elapsedMs: 42,
      }),
    },
  })
  const { result } = await call(api, '/dsh-tsc-max/api/optimize', { method: 'POST', body: { text: '帮我写清楚点' } })
  assert.equal(result.status, 200)
  assert.equal(result.payload.ok, true)
  assert.equal(result.payload.text, '帮我写清楚点（已润色）')
  assert.equal(result.payload.chars.before, 6)
  assert.equal(api.state.optimize.ok, 1)
  assert.equal(api.state.optimize.lastModel, 'deepseek-account/deepseek-flash')
})

test('POST /optimize maps an OptimizeError onto its own HTTP status', async () => {
  const failing = (code, status, message) => createRulesApi({
    currentConfig: optimizingConfig,
    log: () => {},
    optimize: { optimize: async () => { const error = new Error(message); error.code = code; error.status = status; throw error } },
  })

  const tooLong = await call(failing('TOO_LONG', 413, '草稿超长'), '/dsh-tsc-max/api/optimize', { method: 'POST', body: { text: 'x' } })
  assert.equal(tooLong.result.status, 413)
  assert.equal(tooLong.result.payload.code, 'TOO_LONG')
  assert.equal(tooLong.result.payload.error, '草稿超长')

  const disabled = await call(failing('DISABLED', 409, '已关闭'), '/dsh-tsc-max/api/optimize', { method: 'POST', body: { text: 'x' } })
  assert.equal(disabled.result.status, 409)
  assert.equal(disabled.result.payload.ok, false)

  const api = failing('TIMEOUT', 504, '超时')
  const timeout = await call(api, '/dsh-tsc-max/api/optimize', { method: 'POST', body: { text: 'x' } })
  assert.equal(timeout.result.status, 504)
  assert.equal(api.state.optimize.failed, 1)
  assert.deepEqual(api.state.optimize.lastError, { code: 'TIMEOUT', message: '超时' })
})

test('POST /optimize refuses bad bodies and a missing optimizer', async () => {
  const withoutOptimizer = createRulesApi({ currentConfig: optimizingConfig, log: () => {} })
  const notConfigured = await call(withoutOptimizer, '/dsh-tsc-max/api/optimize', { method: 'POST', body: { text: 'x' } })
  assert.equal(notConfigured.result.status, 503)
  assert.equal(notConfigured.result.payload.code, 'NOT_CONFIGURED')

  const api = createRulesApi({ currentConfig: optimizingConfig, log: () => {}, optimize: { optimize: async () => ({}) } })
  const req = new FakeRequest('POST')
  const res = new FakeResponse()
  const pending = api.routes['/dsh-tsc-max/api/optimize'](req, res)
  req.feed('{ not json')
  const bad = await pending
  assert.equal(bad.status, 400)
  assert.equal(bad.payload.code, 'BAD_JSON')
})

test('GET/PATCH/DELETE /config drive the overrides layer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-max-cfg-'))
  const file = path.join(dir, 'config.json')
  let overrides = {}
  const configStore = {
    read: () => overrides,
    write: (patch) => {
      overrides = { ...overrides, ...patch, ...(patch.optimize ? { optimize: { ...(overrides.optimize ?? {}), ...patch.optimize } } : {}) }
      return overrides
    },
    reset: () => {
      overrides = {}
      return overrides
    },
    file: () => file,
  }
  try {
    const api = createRulesApi({
      currentConfig: () => normalizeForApi(overrides),
      log: () => {},
      configStore,
    })

    const initial = await call(api, '/dsh-tsc-max/api/config')
    assert.equal(initial.result.status, 200)
    assert.equal(initial.result.payload.ok, true)
    assert.equal(initial.result.payload.writable, true)
    assert.equal(initial.result.payload.file, file)

    const patched = await call(api, '/dsh-tsc-max/api/config', { method: 'PATCH', body: { optimize: { mode: 'tighten' }, rulesPath: '/etc/passwd' } })
    assert.equal(patched.result.status, 200)
    assert.equal(patched.result.payload.config.optimize.mode, 'tighten')
    assert.equal(overrides.rulesPath, undefined, '白名单之外的字段不会被写盘')

    const reset = await call(api, '/dsh-tsc-max/api/config', { method: 'DELETE' })
    assert.equal(reset.result.status, 200)
    assert.deepEqual(overrides, {})
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/** 最小化的归一化器：测试只关心「覆盖值有没有被读出来」。 */
function normalizeForApi(overrides) {
  return {
    enabled: overrides.enabled ?? true,
    rulesPath: '/nonexistent/rules.json',
    optimize: {
      mode: overrides.optimize?.mode ?? 'polish',
      maxChars: overrides.optimize?.maxChars ?? 12000,
      temperature: 0.3,
      maxTokens: overrides.optimize?.maxTokens ?? 2000,
      timeoutMs: 90000,
      model: null,
    },
  }
}

test('a repeated requestId reuses one model call instead of paying twice', async () => {
  let calls = 0
  const api = createRulesApi({
    currentConfig: optimizingConfig,
    log: () => {},
    optimize: {
      optimize: async ({ text }) => {
        calls += 1
        return { text: text + '（已优化）', model: { provider: 'p', model: 'm' }, chars: { before: text.length, after: text.length + 5 }, elapsedMs: 1 }
      },
    },
  })
  const body = { text: '同一个草稿', requestId: 'req-aaaaaaaa-1111' }
  const first = await call(api, '/dsh-tsc-max/api/optimize', { method: 'POST', body })
  const second = await call(api, '/dsh-tsc-max/api/optimize', { method: 'POST', body })
  assert.equal(calls, 1, '同一 requestId 只应真正调用一次模型')
  assert.equal(first.result.status, 200)
  assert.deepEqual(second.result.payload, first.result.payload)

  const other = await call(api, '/dsh-tsc-max/api/optimize', {
    method: 'POST',
    body: { text: '另一个草稿', requestId: 'req-bbbbbbbb-2222' },
  })
  assert.equal(calls, 2, '不同 requestId 各自调用')
  assert.equal(other.result.status, 200)
})
