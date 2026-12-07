/**
 * dsh-TSC-MAX — rule files.
 *
 * Two files feed the injector, both hot-reloaded by mtime:
 *   - global  : `config.rulesPath` (default `~/.dsh/tsc-max/rules.json`)
 *   - project : `<workspace>/<config.projectRulesName>` (default `.dsh-tsc-max.json`)
 *
 * A project rule with the same `id` as a global rule replaces it, which is how
 * a workspace narrows or overrides a shared instruction without forking the file.
 *
 * Everything here is pure except `loadRules`, which touches the filesystem and
 * never throws: a broken file keeps the last good parse and reports an error.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const RULE_ID_PATTERN = /^[a-z0-9._-]{1,32}$/
export const TRIGGER_MODES = ['any', 'all', 'always']
export const MAX_RULES_PER_FILE = 200
export const MAX_RULE_TEXT = 20_000

/** Written when `createRulesFile` is on and the global file is missing. */
export const TEMPLATE_RULES = Object.freeze({
  version: 1,
  enabled: true,
  rules: [
    {
      id: 'example-json',
      enabled: false,
      priority: 100,
      text: '始终输出合法 JSON，不要包裹解释文字。',
      dedupe: 'once',
      trigger: { mode: 'any', keywords: ['json', '接口'], regex: ['\\bAPI\\b'], exclude: ['不要json'] },
      scope: { workspaces: [], presets: [], agents: [], excludeWorkspaces: [] },
    },
  ],
})

/** Short content fingerprint used in the injection marker and in dedupe. */
export function ruleRevision(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 8)
}

const asString = (value) => (typeof value === 'string' ? value.trim() : '')

const asStringArray = (value, max = 40) => {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    const text = asString(item)
    if (text !== '' && text.length <= 400 && !out.includes(text)) out.push(text)
    if (out.length >= max) break
  }
  return out
}

const asPriority = (value) => {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return 0
  return Math.min(10_000, Math.max(-10_000, Math.trunc(parsed)))
}

/**
 * Compile `trigger.regex` terms defensively: a bad pattern is dropped with a
 * reason instead of failing the whole rule (or the whole file).
 */
function compileRegexps(patterns) {
  const regexps = []
  const errors = []
  for (const pattern of patterns) {
    try {
      regexps.push(new RegExp(pattern, 'i'))
    } catch (error) {
      errors.push(`正则无法编译: ${pattern} (${error?.message ?? error})`)
    }
  }
  return { regexps, errors }
}

/**
 * Normalize one raw rule.
 *
 * Returns `{ ok: true, rule }` or `{ ok: false, id, reason }`; callers collect
 * failures and keep going, because one typo must not silence every other rule.
 */
export function normalizeRule(raw, options = {}) {
  const origin = options.origin ?? 'rules'
  const file = options.file ?? ''
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, id: '(no-id)', reason: '规则不是对象', file, origin }
  }
  const id = asString(raw.id)
  if (!RULE_ID_PATTERN.test(id)) {
    return { ok: false, id: id || '(no-id)', reason: 'id 缺失或不符合 ^[a-z0-9._-]{1,32}$', file, origin }
  }
  const text = typeof raw.text === 'string' ? raw.text : ''
  if (text.trim() === '') {
    return { ok: false, id, reason: 'text 为空', file, origin }
  }
  if (text.length > MAX_RULE_TEXT) {
    return { ok: false, id, reason: `text 超过 ${MAX_RULE_TEXT} 字符`, file, origin }
  }

  const trigger = raw.trigger && typeof raw.trigger === 'object' ? raw.trigger : {}
  const scope = raw.scope && typeof raw.scope === 'object' ? raw.scope : {}
  const mode = TRIGGER_MODES.includes(trigger.mode) ? trigger.mode : 'any'
  const { regexps, errors: regexErrors } = compileRegexps(asStringArray(trigger.regex))

  const rule = {
    id,
    origin,
    file,
    enabled: raw.enabled !== false,
    priority: asPriority(raw.priority),
    text,
    rev: ruleRevision(text),
    dedupe: ['once', 'always', 'turn'].includes(raw.dedupe) ? raw.dedupe : '',
    maxChars: Number.isFinite(Number(raw.maxChars)) && Number(raw.maxChars) > 0 ? Math.floor(Number(raw.maxChars)) : 0,
    separator: typeof raw.separator === 'string' ? raw.separator : '\n\n',
    trigger: {
      mode,
      keywords: asStringArray(trigger.keywords).map((item) => item.toLowerCase()),
      regexps,
      exclude: asStringArray(trigger.exclude).map((item) => item.toLowerCase()),
    },
    scope: {
      workspaces: asStringArray(scope.workspaces).map((item) => item.toLowerCase()),
      presets: asStringArray(scope.presets).map((item) => item.toLowerCase()),
      agents: asStringArray(scope.agents).map((item) => item.toLowerCase()),
      excludeWorkspaces: asStringArray(scope.excludeWorkspaces).map((item) => item.toLowerCase()),
    },
    warnings: regexErrors,
  }
  return { ok: true, rule }
}

/** Parse the text of one rule file into `{ rules, errors, enabled }`. */
export function parseRulesText(text, { file = '', origin = 'rules' } = {}) {
  const errors = []
  let document
  try {
    document = JSON.parse(text)
  } catch (error) {
    return { ok: false, enabled: true, rules: [], errors: [`JSON 解析失败: ${error?.message ?? error}`], file, origin }
  }
  const rules = []
  const container = Array.isArray(document) ? { rules: document } : document
  if (!container || typeof container !== 'object') {
    return { ok: false, enabled: true, rules: [], errors: ['规则文件顶层必须是对象或数组'], file, origin }
  }
  const enabled = container.enabled !== false
  const list = Array.isArray(container.rules) ? container.rules : []
  if (list.length > MAX_RULES_PER_FILE) {
    errors.push(`规则条数 ${list.length} 超过上限 ${MAX_RULES_PER_FILE}，只读取前 ${MAX_RULES_PER_FILE} 条`)
  }
  for (const raw of list.slice(0, MAX_RULES_PER_FILE)) {
    const normalized = normalizeRule(raw, { origin, file })
    if (!normalized.ok) {
      errors.push(`跳过规则 ${normalized.id}: ${normalized.reason}`)
      continue
    }
    for (const warning of normalized.rule.warnings ?? []) errors.push(`规则 ${normalized.rule.id}: ${warning}`)
    rules.push(normalized.rule)
  }
  return { ok: true, enabled, rules, errors, file, origin }
}

/** `mtime:size` fingerprint, or `missing` — the cache key for one file. */
export function fileStamp(file) {
  try {
    const stat = fs.statSync(file)
    return `${stat.mtimeMs}:${stat.size}`
  } catch {
    return 'missing'
  }
}

const fileCache = new Map()

function readFileCached(file, origin) {
  const stamp = fileStamp(file)
  if (stamp === 'missing') return { ok: false, missing: true, enabled: true, rules: [], errors: [], file, origin }
  const cached = fileCache.get(file)
  if (cached && cached.stamp === stamp) return cached.result
  let result
  try {
    result = parseRulesText(fs.readFileSync(file, 'utf8'), { file, origin })
  } catch (error) {
    result = { ok: false, enabled: true, rules: [], errors: [`读取失败: ${error?.message ?? error}`], file, origin }
  }
  fileCache.set(file, { stamp, result })
  return result
}

/** Create the global rule file from the template; never clobbers an existing one. */
export function ensureRulesFile(file) {
  try {
    if (fileStamp(file) !== 'missing') return { created: false }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(TEMPLATE_RULES, null, 2)}\n`, { flag: 'wx' })
    fileCache.delete(file)
    return { created: true }
  } catch (error) {
    return { created: false, error: `无法创建规则文件: ${error?.message ?? error}` }
  }
}

/**
 * Load and merge the global and project rules.
 *
 * Never throws. On a parse failure the caller keeps whatever this returns; the
 * previous good parse is still served from `fileCache` only when the stamp is
 * unchanged, so a broken edit visibly reports "no rules from this file" rather
 * than silently reusing stale rules forever — that is the honest failure mode.
 */
export function loadRules({ config, workspaceDir = '', ensureFile = true } = {}) {
  const errors = []
  const files = []
  const merged = new Map()

  if (ensureFile && config.createRulesFile && config.rulesPath) {
    const created = ensureRulesFile(config.rulesPath)
    if (created.error) errors.push(created.error)
  }

  const globalFile = config.rulesPath
  if (globalFile) {
    const result = readFileCached(globalFile, 'global')
    files.push({ path: globalFile, origin: 'global', present: !result.missing, enabled: result.enabled, count: result.rules.length })
    for (const error of result.errors) errors.push(`${path.basename(globalFile)}: ${error}`)
    if (!result.enabled && result.present) errors.push(`${path.basename(globalFile)}: enabled=false，该文件规则整体不生效`)
    if (result.enabled) for (const rule of result.rules) merged.set(rule.id, rule)
  }

  const projectFile = workspaceDir && config.projectRulesName ? path.join(workspaceDir, config.projectRulesName) : ''
  if (projectFile) {
    const result = readFileCached(projectFile, 'project')
    if (!result.missing) {
      files.push({ path: projectFile, origin: 'project', present: true, enabled: result.enabled, count: result.rules.length })
      for (const error of result.errors) errors.push(`${path.basename(projectFile)}: ${error}`)
      if (!result.enabled) errors.push(`${path.basename(projectFile)}: enabled=false，该文件规则整体不生效`)
      if (result.enabled) for (const rule of result.rules) merged.set(rule.id, rule)
    }
  }

  const rules = [...merged.values()].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
  return { rules, errors, files }
}

/** Test seam: drop the mtime cache. */
export function clearRulesCache() {
  fileCache.clear()
}
