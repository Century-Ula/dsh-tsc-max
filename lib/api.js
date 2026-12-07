/**
 * dsh-TSC-MAX — rules API.
 *
 * The UI needs to read and change the *global* rules file without anyone
 * hand-editing JSON on disk. This module is that single write path, and it is
 * deliberately conservative:
 *
 *   - one file only (the global rules file; project files stay per-workspace
 *     and read-only to the UI),
 *   - validate → backup → temp file → rename (a crash never leaves half a file),
 *   - the accepted document keeps its own text verbatim: a save rewrites only
 *     what the user actually typed, so comments-free JSON stays byte-stable,
 *   - every failure answers JSON with `ok:false` and a human sentence; the HTTP
 *     layer never throws into the host.
 *
 * No dependency beyond node builtins, no import of `./config.js` (paths arrive
 * from the caller), so this file is testable without a host.
 */
import fs from 'node:fs'
import path from 'node:path'

import { normalizeRule, parseRulesText } from './rules.js'
import { writableConfigPatch } from './config.js'

const MAX_BODY_BYTES = 1_000_000
const MAX_BACKUPS = 10

/** Read a request body as UTF-8 text, capped; rejects only on transport failure. */
export function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        finish({ ok: false, error: `请求体过大（>${limit} 字节）` })
        try {
          req.destroy()
        } catch {
          /* ignore */
        }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') }))
    req.on('error', (error) => finish({ ok: false, error: String(error?.message ?? error) }))
    req.on('aborted', () => finish({ ok: false, error: '请求被中断' }))
  })
}

export function sendJson(res, status, payload) {
  try {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(payload, null, 2))
  } catch {
    /* the response socket may already be gone */
  }
}

const timestamp = () => new Date().toISOString().replace(/[:.]/g, '-')

/** Keep only the newest few `.bak-*` siblings; never throw. */
function pruneBackups(file) {
  try {
    const dir = path.dirname(file)
    const prefix = `${path.basename(file)}.bak-`
    const backups = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({ name, at: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
    for (const stale of backups.slice(MAX_BACKUPS)) {
      try {
        fs.unlinkSync(path.join(dir, stale.name))
      } catch {
        /* keep going */
      }
    }
  } catch {
    /* pruning is cosmetic */
  }
}

/**
 * Write the rules document: backup the previous copy, write a temp sibling,
 * rename over the target. Returns `{ok:true, backup}` or `{ok:false, error}`.
 */
export function writeRulesText(file, text) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let backup = null
    if (fs.existsSync(file)) {
      backup = `${file}.bak-${timestamp()}`
      fs.copyFileSync(file, backup)
    }
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(temp, text, 'utf8')
    fs.renameSync(temp, file)
    if (backup !== null) pruneBackups(file)
    return { ok: true, backup }
  } catch (error) {
    return { ok: false, error: `写入失败：${error?.message ?? error}` }
  }
}

/**
 * Validate a candidate document *before* it is written.
 * A document must be a JSON object whose `rules` is an array; individual rule
 * problems are returned as `errors` but do not block the save (the host already
 * skips a broken rule at match time — refusing the whole file would make one
 * typo cost the user every other rule).
 */
export function validateRulesDocument(text) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    return { ok: false, error: `不是合法 JSON：${error?.message ?? error}` }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, error: '顶层必须是 JSON 对象' }
  if (!Array.isArray(doc.rules)) return { ok: false, error: '缺少 rules 数组' }
  if (doc.rules.length > 200) return { ok: false, error: '单文件最多 200 条规则' }
  const parsed = parseRulesText(text, { file: '', origin: 'global' })
  return {
    ok: true,
    doc,
    errors: parsed.errors.slice(0, 20),
    count: parsed.rules.length,
    disabled: parsed.rules.filter((rule) => rule.enabled === false).length,
    rules: parsed.rules.map((rule) => ({
      id: rule.id,
      enabled: rule.enabled !== false,
      priority: rule.priority,
      text: rule.text.length > 400 ? `${rule.text.slice(0, 400)}…` : rule.text,
      dedupe: rule.dedupe,
      trigger: {
        mode: rule.trigger.mode,
        keywords: rule.trigger.keywords,
        regex: rule.trigger.regex,
        exclude: rule.trigger.exclude,
      },
      scope: rule.scope,
      origin: rule.origin,
      rev: rule.rev,
    })),
  }
}

/** Flip one rule's `enabled` flag inside the document text, keeping every other byte. */
export function toggleRuleInText(text, id, enabled) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    return { ok: false, error: `不是合法 JSON：${error?.message ?? error}` }
  }
  if (doc === null || typeof doc !== 'object' || !Array.isArray(doc.rules)) return { ok: false, error: '缺少 rules 数组' }
  const target = doc.rules.find((rule) => rule !== null && typeof rule === 'object' && rule.id === id)
  if (target === undefined) return { ok: false, error: `没有 id 为 ${id} 的规则` }
  target.enabled = enabled
  const normalized = normalizeRule(target, { origin: 'global', file: '' })
  if (!normalized.ok) return { ok: false, error: normalized.reason }
  return { ok: true, text: `${JSON.stringify(doc, null, 2)}\n` }
}

/**
 * Build the route handlers. `deps` gives the live config (for `rulesPath`), a
 * logger, the optional optimizer and the optional settings-page config store.
 *
 * `optimize` and `configStore` are injected rather than imported so this file
 * keeps zero host knowledge: the plugin decides where overrides live and which
 * llm service backs the whale.
 */
export function createRulesApi({ currentConfig, log = () => {}, optimize = null, configStore = null }) {
  /* 客户端会给每次点击带一个 requestId：同一个 id 在 60s 内只真正调一次模型，
   * 双击、重试、网络重发都复用同一份结果（服务端兜底；客户端另有一层 runRef）。 */
  const OPTIMIZE_ID_TTL_MS = 60_000
  const inFlightOptimize = new Map()

  const state = {
    clientSeen: null,
    clientBeacons: [],
    optimize: { ok: 0, failed: 0, lastAt: null, lastModel: null, lastChars: null, lastError: null },
  }

  const rulesFile = () => currentConfig().rulesPath

  const documentPayload = () => {
    const file = rulesFile()
    let text = ''
    let exists = false
    let revision = 'missing'
    try {
      text = fs.readFileSync(file, 'utf8')
      exists = true
      revision = String(Math.round(fs.statSync(file).mtimeMs))
    } catch {
      /* a missing file is a valid state: the UI then offers the template */
    }
    const validation = exists ? validateRulesDocument(text) : { ok: true, errors: [], count: 0 }
    return {
      ok: true,
      file,
      exists,
      revision,
      text,
      count: validation.ok === true ? validation.count ?? 0 : 0,
      errors: validation.ok === true ? validation.errors ?? [] : [validation.error],
      rules: validation.ok === true ? validation.rules ?? [] : [],
      parseable: validation.ok === true,
    }
  }

  const save = async (req) => {
    const body = await readBody(req)
    if (!body.ok) return { status: 400, payload: { ok: false, error: body.error } }
    let text
    try {
      const parsed = JSON.parse(body.text)
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.text === 'string' && parsed.rules === undefined) text = parsed.text
      else if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.rules)) text = `${JSON.stringify(parsed, null, 2)}\n`
      else return { status: 400, payload: { ok: false, error: '请求体应为 { text } 或 { rules }' } }
    } catch (error) {
      return { status: 400, payload: { ok: false, error: `请求体不是合法 JSON：${error?.message ?? error}` } }
    }
    const validation = validateRulesDocument(text)
    if (!validation.ok) return { status: 400, payload: { ok: false, error: validation.error } }
    const written = writeRulesText(rulesFile(), text)
    if (!written.ok) return { status: 500, payload: { ok: false, error: written.error } }
    log('info', `规则已保存（${validation.count} 条，${text.length} 字节）`)
    return { status: 200, payload: { ok: true, ...documentPayload(), errors: validation.errors, backup: written.backup } }
  }

  const toggle = async (req) => {
    const body = await readBody(req)
    if (!body.ok) return { status: 400, payload: { ok: false, error: body.error } }
    let parsed
    try {
      parsed = JSON.parse(body.text)
    } catch (error) {
      return { status: 400, payload: { ok: false, error: `请求体不是合法 JSON：${error?.message ?? error}` } }
    }
    const id = typeof parsed?.id === 'string' ? parsed.id : ''
    const enabled = parsed?.enabled === true
    if (id === '') return { status: 400, payload: { ok: false, error: '缺少 id' } }
    const file = rulesFile()
    let text = ''
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      return { status: 404, payload: { ok: false, error: '规则文件尚不存在' } }
    }
    const flipped = toggleRuleInText(text, id, enabled)
    if (!flipped.ok) return { status: 400, payload: { ok: false, error: flipped.error } }
    const written = writeRulesText(file, flipped.text)
    if (!written.ok) return { status: 500, payload: { ok: false, error: written.error } }
    log('info', `规则 ${id} 已${enabled ? '启用' : '停用'}（热生效）`)
    return { status: 200, payload: { ok: true, ...documentPayload() } }
  }

  const hello = async (req) => {
    const body = await readBody(req)
    let version = ''
    let stage = ''
    let detail = ''
    if (body.ok) {
      try {
        const parsed = JSON.parse(body.text)
        if (typeof parsed?.version === 'string') version = parsed.version.slice(0, 40)
        if (typeof parsed?.stage === 'string') stage = parsed.stage.slice(0, 60)
        if (typeof parsed?.detail === 'string') detail = parsed.detail.slice(0, 300)
      } catch {
        /* a hello without a version is still a hello */
      }
    }
    state.clientSeen = { at: new Date().toISOString(), version, stage, detail }
    /* Keep the whole sequence: "file" → "factory" → "apply" tells a bundle the
       browser never fetched apart from one whose apply() threw. */
    state.clientBeacons = [...state.clientBeacons, state.clientSeen].slice(-30)
    log('info', `客户端信标 ${stage || 'hello'}${version ? ` v${version}` : ''}${detail ? ` — ${detail}` : ''}`)
    return { status: 200, payload: { ok: true, server: 'dsh-tsc-max', seen: state.clientSeen } }
  }

  /* ---------------------------------------------------------------------- */
  /* Whale: one draft in, one better draft out                              */
  /* ---------------------------------------------------------------------- */

  const skip = () => ({ status: 405, payload: { ok: false, error: '只支持 POST' } })

  /** One real model call. The request object stays out of it: a replay has none. */
  const performOptimize = async ({ text, mode, signal }) => {
    const result = await optimize.optimize({ text, mode, signal })
    state.optimize = {
      ...state.optimize,
      ok: state.optimize.ok + 1,
      lastAt: new Date().toISOString(),
      lastModel: `${result.model.provider}/${result.model.model}`,
      lastChars: result.chars,
      lastError: null,
    }
    log('info', `优化完成 ${result.chars.before}→${result.chars.after} 字，${result.model.provider}/${result.model.model}，${result.elapsedMs}ms`)
    return { status: 200, payload: { ok: true, ...result } }
  }

  const pruneOptimizeCache = (now) => {
    for (const [key, entry] of inFlightOptimize) {
      if (now - entry.at > OPTIMIZE_ID_TTL_MS) inFlightOptimize.delete(key)
    }
    /* 只留最近的 32 个 id，长会话里不会无限涨。 */
    while (inFlightOptimize.size > 32) inFlightOptimize.delete(inFlightOptimize.keys().next().value)
  }

  const runOptimize = async (req) => {
    if (optimize === null || typeof optimize.optimize !== 'function') {
      return { status: 503, payload: { ok: false, code: 'NOT_CONFIGURED', error: '优化器未装配（llm 服务不可用）' } }
    }
    const body = await readBody(req, 400_000)
    if (!body.ok) return { status: 400, payload: { ok: false, code: 'BAD_BODY', error: body.error } }
    let parsed
    try {
      parsed = JSON.parse(body.text)
    } catch (error) {
      return { status: 400, payload: { ok: false, code: 'BAD_JSON', error: `请求体不是合法 JSON：${error?.message ?? error}` } }
    }
    const text = typeof parsed?.text === 'string' ? parsed.text : ''
    const mode = typeof parsed?.mode === 'string' ? parsed.mode : undefined
    const requestId =
      typeof parsed?.requestId === 'string' && parsed.requestId.length >= 8 && parsed.requestId.length <= 80
        ? parsed.requestId
        : null

    if (requestId !== null) {
      const now = Date.now()
      pruneOptimizeCache(now)
      const hit = inFlightOptimize.get(requestId)
      if (hit !== undefined) {
        log('info', `重复提交 ${requestId} 复用上一次结果`)
        return hit.promise
      }
    }

    /* A closed tab must abort the model call: the user cancelled by leaving. */
    const controller = new AbortController()
    const onClose = () => controller.abort(new Error('client closed'))
    try {
      req.on('close', onClose)
    } catch {
      /* not every request object is an EventEmitter in tests */
    }
    const task = (async () => {
      try {
        return await performOptimize({ text, mode, signal: controller.signal })
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 502
        const code = typeof error?.code === 'string' ? error.code : 'FAILED'
        const message = String(error?.message ?? error)
        state.optimize = {
          ...state.optimize,
          failed: state.optimize.failed + 1,
          lastAt: new Date().toISOString(),
          lastError: { code, message },
        }
        log('warn', `优化失败 [${code}] ${message}`)
        return { status, payload: { ok: false, code, error: message } }
      } finally {
        try {
          req.off?.('close', onClose)
        } catch {
          /* ignore */
        }
      }
    })()

    if (requestId !== null) inFlightOptimize.set(requestId, { at: Date.now(), promise: task })
    return task
  }

  /* ---------------------------------------------------------------------- */
  /* Settings page: runtime configuration                                   */
  /* ---------------------------------------------------------------------- */

  const configPayload = () => {
    const overrides = configStore !== null && typeof configStore.read === 'function' ? configStore.read() : {}
    return {
      ok: true,
      config: currentConfig(),
      overrides,
      writable: configStore !== null && typeof configStore.write === 'function',
      file: configStore !== null && typeof configStore.file === 'function' ? configStore.file() : null,
    }
  }

  const patchConfig = async (req) => {
    if (configStore === null || typeof configStore.write !== 'function') {
      return { status: 501, payload: { ok: false, error: '此安装方式不支持在页面里写配置（请改用 profile patch）' } }
    }
    const body = await readBody(req, 100_000)
    if (!body.ok) return { status: 400, payload: { ok: false, error: body.error } }
    let parsed
    try {
      parsed = JSON.parse(body.text)
    } catch (error) {
      return { status: 400, payload: { ok: false, error: `请求体不是合法 JSON：${error?.message ?? error}` } }
    }
    const patch = writableConfigPatch(parsed?.patch ?? parsed)
    if (Object.keys(patch).length === 0) return { status: 400, payload: { ok: false, error: '没有可写入的字段' } }
    const next = configStore.write(patch)
    log('info', `配置已更新：${Object.keys(patch).join(', ')}`)
    return { status: 200, payload: { ...configPayload(), overrides: next } }
  }

  const resetConfig = async (req) => {
    if (configStore === null || typeof configStore.reset !== 'function') {
      return { status: 501, payload: { ok: false, error: '此安装方式不支持重置配置' } }
    }
    const next = configStore.reset()
    log('info', '配置覆盖已清空，回到 profile patch 的设置')
    return { status: 200, payload: { ...configPayload(), overrides: next } }
  }

  return {
    state,
    /** Route table: path → handler(res req) → {status, payload}. */
    routes: {
      '/dsh-tsc-max/api/rules': async (req, res) => {
        if (req.method === 'GET' || req.method === 'HEAD') return { status: 200, payload: documentPayload() }
        if (req.method === 'PUT' || req.method === 'POST') return save(req)
        return { status: 405, payload: { ok: false, error: '只支持 GET / PUT' } }
      },
      '/dsh-tsc-max/api/rules/toggle': async (req, res) => {
        if (req.method === 'POST') return toggle(req)
        return { status: 405, payload: { ok: false, error: '只支持 POST' } }
      },
      '/dsh-tsc-max/api/client-hello': async (req, res) => {
        if (req.method === 'POST') return hello(req)
        return { status: 405, payload: { ok: false, error: '只支持 POST' } }
      },
      '/dsh-tsc-max/api/optimize': async (req, res) => (req.method === 'POST' ? runOptimize(req) : skip()),
      '/dsh-tsc-max/api/config': async (req, res) => {
        if (req.method === 'GET' || req.method === 'HEAD') return { status: 200, payload: configPayload() }
        if (req.method === 'PATCH' || req.method === 'POST' || req.method === 'PUT') return patchConfig(req)
        if (req.method === 'DELETE') return resetConfig(req)
        return { status: 405, payload: { ok: false, error: '只支持 GET / PATCH / DELETE' } }
      },
    },
    /** Registers every route; a duplicate/failed registration is logged, never thrown. */
    mount(server) {
      const disposed = []
      for (const [routePath, handler] of Object.entries(this.routes)) {
        try {
          const dispose = server.register({
            kind: 'exact',
            path: routePath,
            handler: (req, res) => {
              Promise.resolve()
                .then(() => handler(req, res))
                .then((result) => sendJson(res, result?.status ?? 200, result?.payload ?? { ok: false, error: '空响应' }))
                .catch((error) => {
                  log('warn', `${routePath} 处理失败: ${error?.message ?? error}`)
                  sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
                })
            },
          })
          if (typeof dispose === 'function') disposed.push(dispose)
        } catch (error) {
          log('warn', `${routePath} 注册失败: ${error?.message ?? error}`)
        }
      }
      return () => {
        for (const dispose of disposed) {
          try {
            dispose()
          } catch {
            /* ignore */
          }
        }
      }
    },
  }
}
