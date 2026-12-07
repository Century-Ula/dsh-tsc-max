/**
 * dsh-TSC-MAX — global configuration.
 *
 * Every static import in this file is a Node builtin. `@deepseek-ai/schemastery`
 * — the package that turns an exported `Config` into a Settings form — is loaded
 * through a *guarded dynamic* import instead, because a plugin installed as a
 * link (`profile/node_modules/dsh-tsc-max -> C:\\SSP\\E\\dsh-TSC-MAX`) is resolved
 * by realpath: bare specifiers resolve from `C:\\SSP\\E`, where no `node_modules`
 * exists, so a static `import '@deepseek-ai/schemastery'` throws before the
 * first line of the plugin runs and the plugin vanishes with no log. The same
 * lesson is recorded in `zs-plugin/docs/DEVELOPMENT.md` §2.1 for this workspace.
 *
 * With the package present we get the Settings form; without it the plugin
 * still loads and the profile patch row remains the configuration surface.
 *
 * There are two configuration layers on purpose:
 *   1. the profile patch row / Config schema (deployment defaults), and
 *   2. `~/.dsh/tsc-max/config.json` (user overrides written by the settings
 *      page at runtime).
 * The overrides file wins, because a form the user just saved must take effect
 * without editing YAML and reloading the host. `normalizeConfig(raw, overrides)`
 * stays pure so the merge order is testable without touching the disk.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PLUGIN_NAME = 'dsh-tsc-max'
export const PLUGIN_TITLE = 'dsh-TSC-MAX'
export const PLUGIN_VERSION = '3.6.0'

/** Log verbosity, most quiet first. */
export const LOG_LEVELS = ['silent', 'warn', 'info', 'debug']

/** When a rule may be injected again inside the same session. */
export const DEDUPE_MODES = ['once', 'always', 'turn']

/** How aggressively the whale rewrites the draft. */
export const OPTIMIZE_MODES = ['enhance', 'polish', 'tighten', 'structure']

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  rulesPath: '',
  projectRulesName: '.dsh-tsc-max.json',
  maxAppendedChars: 8000,
  maxRulesPerSubmit: 8,
  dedupe: 'once',
  logLevel: 'warn',
  statusRoute: true,
  createRulesFile: true,
  optimize: Object.freeze({
    mode: 'enhance',
    maxChars: 12000,
    temperature: 0.3,
    maxTokens: 2000,
    timeoutMs: 90_000,
    model: null,
  }),
})

/** `~/.dsh/tsc-max/rules.json` — the global rule file every session reads. */
export function defaultRulesPath() {
  return path.join(os.homedir(), '.dsh', 'tsc-max', 'rules.json')
}

/** `~/.dsh/tsc-max/config.json` — what the settings page writes at runtime. */
export function defaultOverridesPath() {
  return path.join(os.homedir(), '.dsh', 'tsc-max', 'config.json')
}

/** Expand a leading `~` and resolve to an absolute path. */
export function resolvePath(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  const named = text === '' ? fallback : text
  if (named === '') return ''
  const expanded = named.startsWith('~') ? path.join(os.homedir(), named.slice(1)) : named
  return path.resolve(expanded)
}

/**
 * Read a raw entry config without assuming a shape.
 *
 * Config arrives either as a plain object (patch row), or — for schemas
 * declared `.volatile()` — as a live handle exposing `get()`; both show up in
 * DSH plugins (`dsh-modelgo-provider` uses the handle form).
 */
export function unwrapConfig(raw) {
  try {
    if (typeof raw === 'function') return raw() ?? {}
    if (raw && typeof raw.get === 'function') return raw.get() ?? {}
  } catch {
    /* a broken handle must not take the plugin down; fall back to defaults */
  }
  return raw
}

const asBool = (value, fallback) => (typeof value === 'boolean' ? value : fallback)

const asInt = (value, fallback, min, max) => {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

const asNumber = (value, fallback, min, max) => {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

const asEnum = (value, allowed, fallback) =>
  typeof value === 'string' && allowed.includes(value) ? value : fallback

const asText = (value, fallback, maxLength) => {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (trimmed === '') return fallback
  return trimmed.slice(0, maxLength)
}

/**
 * A model override is `{ provider, model }`, or `null` for “follow the session”.
 * Anything half-filled is discarded: a provider without a model cannot stream.
 */
export function normalizeModelOverride(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'object' && typeof value.provider === 'string' && typeof value.model === 'string') {
    const provider = value.provider.trim()
    const model = value.model.trim()
    if (provider !== '' && model !== '') return { provider, model }
  }
  return null
}

function normalizeOptimize(raw) {
  const value = raw && typeof raw === 'object' ? raw : {}
  return {
    mode: asEnum(value.mode, OPTIMIZE_MODES, DEFAULT_CONFIG.optimize.mode),
    maxChars: asInt(value.maxChars, DEFAULT_CONFIG.optimize.maxChars, 200, 200_000),
    temperature: asNumber(value.temperature, DEFAULT_CONFIG.optimize.temperature, 0, 2),
    maxTokens: asInt(value.maxTokens, DEFAULT_CONFIG.optimize.maxTokens, 64, 32_000),
    timeoutMs: asInt(value.timeoutMs, DEFAULT_CONFIG.optimize.timeoutMs, 5_000, 600_000),
    model: normalizeModelOverride(value.model),
  }
}

/**
 * Normalize one entry config into the shape the rest of the plugin uses.
 *
 * Pure and total: any field may be missing or malformed, and the result still
 * carries a usable value for every key. `overrides` is the settings-page layer
 * and wins over the patch row, field by field.
 */
export function normalizeConfig(raw, overrides = {}) {
  const value = unwrapConfig(raw)
  const base = value && typeof value === 'object' ? value : {}
  const extra = overrides && typeof overrides === 'object' ? overrides : {}
  const merged = { ...DEFAULT_CONFIG, ...base, ...extra }

  // `DSH_TSC_MAX=0|1` is a process-wide escape hatch, mirroring the
  // `DSH_DELIVERY_GATE` idiom in dsh-flash-presets: turn the injector off for a
  // single host process without editing the profile patch.
  const env = typeof process.env.DSH_TSC_MAX === 'string' ? process.env.DSH_TSC_MAX.trim() : ''
  const enabledByEnv = env === '0' ? false : env === '1' ? true : asBool(merged.enabled, true)

  return {
    enabled: enabledByEnv,
    rulesPath: resolvePath(merged.rulesPath, defaultRulesPath()),
    projectRulesName: asText(merged.projectRulesName, DEFAULT_CONFIG.projectRulesName, 128),
    maxAppendedChars: asInt(merged.maxAppendedChars, DEFAULT_CONFIG.maxAppendedChars, 200, 200_000),
    maxRulesPerSubmit: asInt(merged.maxRulesPerSubmit, DEFAULT_CONFIG.maxRulesPerSubmit, 1, 64),
    dedupe: asEnum(merged.dedupe, DEDUPE_MODES, DEFAULT_CONFIG.dedupe),
    logLevel: asEnum(merged.logLevel, LOG_LEVELS, DEFAULT_CONFIG.logLevel),
    statusRoute: asBool(merged.statusRoute, DEFAULT_CONFIG.statusRoute),
    createRulesFile: asBool(merged.createRulesFile, DEFAULT_CONFIG.createRulesFile),
    optimize: normalizeOptimize({
      ...normalizeOptimize(base.optimize),
      ...(extra.optimize && typeof extra.optimize === 'object' ? extra.optimize : {}),
    }),
  }
}

/* -------------------------------------------------------------------------- */
/* Overrides file                                                             */
/* -------------------------------------------------------------------------- */

/** Read the settings-page layer; a missing or broken file is simply “no overrides”. */
export function readOverrides(file = defaultOverridesPath()) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Merge `patch` into the overrides file and return the new content.
 *
 * Written through a temp file + rename so a crash mid-write cannot leave the
 * host reading half a JSON document on the next request.
 */
export function writeOverrides(patch, file = defaultOverridesPath()) {
  const current = readOverrides(file)
  const next = { ...current, ...(patch && typeof patch === 'object' ? patch : {}) }
  if (next.optimize && typeof next.optimize === 'object') {
    next.optimize = { ...(current.optimize ?? {}), ...next.optimize }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  fs.renameSync(temp, file)
  return next
}

/** Drop every runtime override, returning to the patch-row configuration. */
export function clearOverrides(file = defaultOverridesPath()) {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* nothing to clear is the desired end state anyway */
  }
  return {}
}

/** The subset of a normalized config the settings page is allowed to write. */
export function writableConfigPatch(input) {
  const value = input && typeof input === 'object' ? input : {}
  const patch = {}
  if (typeof value.enabled === 'boolean') patch.enabled = value.enabled
  if (typeof value.logLevel === 'string' && LOG_LEVELS.includes(value.logLevel)) patch.logLevel = value.logLevel
  if (typeof value.dedupe === 'string' && DEDUPE_MODES.includes(value.dedupe)) patch.dedupe = value.dedupe
  if (typeof value.maxAppendedChars === 'number') patch.maxAppendedChars = value.maxAppendedChars
  if (typeof value.maxRulesPerSubmit === 'number') patch.maxRulesPerSubmit = value.maxRulesPerSubmit
  if (value.optimize && typeof value.optimize === 'object') {
    const optimize = {}
    if (typeof value.optimize.mode === 'string' && OPTIMIZE_MODES.includes(value.optimize.mode)) {
      optimize.mode = value.optimize.mode
    }
    if (typeof value.optimize.maxChars === 'number') optimize.maxChars = value.optimize.maxChars
    if (typeof value.optimize.temperature === 'number') optimize.temperature = value.optimize.temperature
    if (typeof value.optimize.maxTokens === 'number') optimize.maxTokens = value.optimize.maxTokens
    if (typeof value.optimize.timeoutMs === 'number') optimize.timeoutMs = value.optimize.timeoutMs
    if ('model' in value.optimize) optimize.model = normalizeModelOverride(value.optimize.model)
    if (Object.keys(optimize).length > 0) patch.optimize = optimize
  }
  return patch
}

/**
 * The exported schema, or `undefined` when schemastery cannot be reached.
 *
 * `undefined` is a supported state: `dsh-agent-butler` ships no schema at all
 * and still loads, with its config read from the patch row.
 */
export async function buildConfigSchema() {
  try {
    const loaded = await import('@deepseek-ai/schemastery')
    const z = loaded?.default ?? loaded
    if (!z || typeof z.object !== 'function') return undefined
    const schema = z.object({
      enabled: z.boolean().default(true).description('总开关：关闭后不再向任何请求追加内容，鲸鱼按钮也不再优化。'),
      rulesPath: z.string().default('').description('全局规则文件路径，留空表示 ~/.dsh/tsc-max/rules.json。'),
      projectRulesName: z
        .string()
        .default(DEFAULT_CONFIG.projectRulesName)
        .description('工作区根目录下的项目级规则文件名，同名 id 覆盖全局规则。'),
      maxAppendedChars: z.number().default(DEFAULT_CONFIG.maxAppendedChars).description('单次提交追加内容的总字符预算。'),
      maxRulesPerSubmit: z.number().default(DEFAULT_CONFIG.maxRulesPerSubmit).description('单次提交最多注入的规则条数。'),
      dedupe: z.union(DEDUPE_MODES).default(DEFAULT_CONFIG.dedupe).description('规则未显式声明 dedupe 时使用的默认策略。'),
      logLevel: z.union(LOG_LEVELS).default(DEFAULT_CONFIG.logLevel).description('日志级别；任何时候都不会记录规则正文。'),
      statusRoute: z.boolean().default(true).description('是否对外提供 /dsh-tsc-max/api/status 状态路由。'),
      createRulesFile: z.boolean().default(true).description('规则文件不存在时是否自动写一个带禁用示例的文件。'),
      optimize: z
        .object({
          mode: z.union(OPTIMIZE_MODES).default(DEFAULT_CONFIG.optimize.mode).description('优化模式。'),
          maxChars: z.number().default(DEFAULT_CONFIG.optimize.maxChars).description('送进模型的最大输入字符数。'),
          temperature: z.number().default(DEFAULT_CONFIG.optimize.temperature).description('采样温度。'),
          maxTokens: z.number().default(DEFAULT_CONFIG.optimize.maxTokens).description('输出 token 上限。'),
          timeoutMs: z.number().default(DEFAULT_CONFIG.optimize.timeoutMs).description('单次优化的超时毫秒数。'),
          model: z
            .any()
            .default(null)
            .description('覆盖模型 { provider, model }；留空表示跟随当前会话默认模型。'),
        })
        .default({})
        .description('鲸鱼一键优化的参数。'),
    })
    return typeof schema?.description === 'function' ? schema.description('dsh-TSC-MAX 提示词增强插件') : schema
  } catch {
    return undefined
  }
}

/**
 * Top-level await on purpose: Cordis reads the `Config` export after the module
 * has finished evaluating, so either branch is settled by then.
 */
export const Config = await buildConfigSchema()
