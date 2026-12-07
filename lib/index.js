/**
 * dsh-TSC-MAX — host plugin entry.
 *
 * Hooks exactly one host event, `agent/pre-step`, which is the moment a
 * submitted message becomes the messages of a step ("replace the messages that
 * enter it" is the event's own contract). Nothing else is touched:
 *
 *   - no system-prompt section (no contest with butler / presets / delivery-gate)
 *   - no `llm/stream` rewriting (that request is deep-frozen and must stay a
 *     pure function of the session log)
 *   - no tools, no client module — a host-only behaviour with a small status route
 *
 * Every failure path returns the untouched decision: a broken rule file must
 * never break a user's turn.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  Config,
  LOG_LEVELS,
  OPTIMIZE_MODES,
  PLUGIN_NAME,
  PLUGIN_TITLE,
  PLUGIN_VERSION,
  clearOverrides,
  defaultOverridesPath,
  normalizeConfig,
  readOverrides,
  writeOverrides,
} from './config.js'
import { historyTextFromMessages, planInjection } from './plan.js'
import { createRulesApi } from './api.js'
import { createOptimizer } from './optimize.js'
import { loadRules } from './rules.js'

export { Config }
export const name = PLUGIN_NAME
export const version = PLUGIN_VERSION

const SEVERITY = { silent: -1, warn: 0, info: 1, debug: 2 }
const RECENT_LIMIT = 50
const MAX_SESSIONS = 64
const MAX_INJECTED_PER_SESSION = 500
const LOG_MAX_BYTES = 256 * 1024
const LOG_KEEP_BYTES = 128 * 1024

const logPath = path.join(os.homedir(), '.dsh', 'tsc-max', 'tsc-max.log')
let logWrites = 0

/** Append one line to the plugin's own log; never throws, never blocks a turn on failure. */
function fileLog(message) {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`)
    logWrites += 1
    if (logWrites % 50 === 0) {
      const stat = fs.statSync(logPath)
      if (stat.size > LOG_MAX_BYTES) {
        const text = fs.readFileSync(logPath, 'utf8')
        fs.writeFileSync(logPath, text.slice(-LOG_KEEP_BYTES))
      }
    }
  } catch {
    /* a log file must never be the reason a turn fails */
  }
}

const errorText = (error) => String(error?.stack ?? error?.message ?? error)

/**
 * Read the session's committed directory.
 *
 * `workingDirectory.get(session)` is the synchronous, no-I/O source; the
 * service is optional, and `Session.header.cwd` is the last resort. Returning
 * `''` (unknown) is better than guessing a directory from the host process.
 */
/**
 * Best-effort read of the host's web-client module table.
 *
 * Diagnostics only: it answers "does the browser even have a copy of this
 * plugin?" without needing the GUI's auth token. Every field is optional,
 * because the service is optional and its graph is host-owned.
 */
function clientModuleInfo(ctx) {
  try {
    const table = ctx.get('clientModules')
    if (!table || typeof table !== 'object') return { available: false }
    const info = { available: true, id: PLUGIN_NAME }
    if (typeof table.clientPath === 'function') info.bundlePath = table.clientPath(PLUGIN_NAME) ?? null
    if (typeof table.graph === 'function') {
      const graph = table.graph()
      const entries = Array.isArray(graph?.entries) ? graph.entries : []
      const mine = entries.find((entry) => entry?.id === PLUGIN_NAME)
      info.graphRev = graph?.rev ?? null
      info.entryCount = entries.length
      info.inGraph = Boolean(mine)
      info.entryUrl = mine?.url ?? null
      info.entryRev = mine?.rev ?? null
      info.immediately = mine?.immediately ?? null
    }
    return info
  } catch (error) {
    return { available: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Mount the HTTP surface once the host's Web server actually exists.
 *
 * A cold boot applies this plugin BEFORE `webServer` is provided, so the
 * previous one-shot `ctx.get('webServer')` check dropped both routes for the
 * whole run — the field log said `--- apply() 完成: preStep=true status=false
 * api=false` and `/dsh-tsc-max/api/status` answered 404 until the next hot
 * reload. `ctx.inject(deps, cb)` is the contract for exactly this: the callback
 * runs when the service appears, and runs again on a fresh context when the
 * host re-provisions it, so registration self-heals instead of being lost.
 *
 * Everything registered here lives inside `hostCtx.effect`, so a dispose
 * releases the routes before a re-registration and a duplicate-registration
 * clash cannot happen.
 */
function mountRoutes(ctx, { log, health, statusHandler, rulesApi }) {
  const register = (server) => {
    const disposes = []
    try {
      const dispose = server.register({
        kind: 'exact',
        path: '/dsh-tsc-max/api/status',
        handler: statusHandler,
      })
      if (typeof dispose === 'function') disposes.push(dispose)
      health.routes.status = true
      fileLog('状态路由已注册 /dsh-tsc-max/api/status')
    } catch (error) {
      fileLog(`状态路由注册失败（可能被上一个实例占用）: ${error?.message ?? error}`)
      log('warn', `状态路由注册失败: ${error?.message ?? error}`)
    }
    try {
      const dispose = rulesApi.mount(server)
      if (typeof dispose === 'function') disposes.push(dispose)
      health.routes.api = true
      fileLog('规则 API 已注册 /dsh-tsc-max/api/rules')
    } catch (error) {
      fileLog(`规则 API 注册失败: ${error?.message ?? error}`)
      log('warn', `规则 API 注册失败: ${error?.message ?? error}`)
    }
    return () => {
      health.routes.status = false
      health.routes.api = false
      for (const dispose of disposes) {
        try {
          dispose()
        } catch {
          /* 释放失败不应影响下一次注册 */
        }
      }
    }
  }

  if (typeof ctx?.inject !== 'function') {
    // 老宿主没有 ctx.inject：退回一次性探测，但缺口要看得见（不再用 debug）。
    try {
      const server = typeof ctx?.get === 'function' ? ctx.get('webServer') : undefined
      if (server && typeof server.register === 'function') ctx.effect(() => register(server), 'dsh-tsc-max: routes')
      else log('warn', 'webServer 服务不可用且宿主不支持 ctx.inject，HTTP 路由未挂载')
    } catch (error) {
      log('warn', `HTTP 路由挂载失败: ${error?.message ?? error}`)
    }
    return
  }

  try {
    ctx.inject(['webServer'], (hostCtx) => {
      hostCtx.effect(() => {
        const server = hostCtx?.webServer
        if (!server || typeof server.register !== 'function') {
          log('warn', 'webServer 已提供但没有 register，HTTP 路由未挂载')
          return () => {}
        }
        return register(server)
      }, 'dsh-tsc-max: routes')
    })
  } catch (error) {
    log('warn', `HTTP 路由挂载失败: ${error?.message ?? error}`)
  }
}

function resolveWorkspace(ctx, agent) {
  try {
    const service = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : undefined
    if (service && typeof service.get === 'function' && agent?.session) {
      const dir = service.get(agent.session)
      if (typeof dir === 'string' && dir !== '') return dir
    }
    if (service && typeof service.defaultDirectory === 'string' && service.defaultDirectory !== '') return service.defaultDirectory
  } catch {
    /* service shape varies; fall through */
  }
  try {
    const cwd = agent?.session?.header?.cwd
    if (typeof cwd === 'string' && cwd !== '') return cwd
  } catch {
    /* ignore */
  }
  return ''
}

/** Read the agent preset id, when the presets service is present. */
function resolvePreset(ctx, agent) {
  try {
    const service = typeof ctx?.get === 'function' ? ctx.get('agentPresets') : undefined
    if (service && typeof service.presetForSession === 'function' && agent?.session) {
      const preset = service.presetForSession(agent.session)
      if (typeof preset === 'string') return preset
    }
  } catch {
    /* preset dimension then behaves as unconstrained */
  }
  return ''
}

function deriveHistory(agent) {
  try {
    const session = agent?.session
    if (session && typeof session.deriveMessages === 'function') return session.deriveMessages()
  } catch {
    /* history is only dedupe evidence; losing it degrades to the in-process map */
  }
  return []
}

export function apply(ctx, config) {
  const startedAt = Date.now()
  const health = { startupError: null, preStep: false, routes: { status: false, api: false } }
  const apiRef = { current: null }
  const stats = { steps: 0, injected: 0, skipped: 0, errors: 0, lastError: null, lastStepAt: null }
  const recent = []
  const sessions = new Map()

  fileLog(`--- apply() entered (v${PLUGIN_VERSION})`)

  const currentConfig = () => {
    try {
      // Settings-page overrides win over the profile patch row; both are read
      // on every use so a saved form takes effect on the very next request.
      return normalizeConfig(config, readOverrides())
    } catch {
      return normalizeConfig({})
    }
  }

  const log = (level, message) => {
    try {
      const cfg = currentConfig()
      const threshold = SEVERITY[cfg.logLevel] ?? SEVERITY.warn
      if ((SEVERITY[level] ?? 0) > threshold) return
      fileLog(`${level} ${message}`)
      if (level === 'warn') ctx?.logger?.warn?.(`${PLUGIN_NAME}: ${message}`)
      else ctx?.logger?.info?.(`${PLUGIN_NAME}: ${message}`)
    } catch {
      /* logging must never throw into the turn */
    }
  }

  const stateFor = (agentId) => {
    const key = agentId === '' ? '(anonymous)' : agentId
    let state = sessions.get(key)
    if (state === undefined) {
      state = { injected: new Map(), touchedAt: Date.now() }
      sessions.set(key, state)
      if (sessions.size > MAX_SESSIONS) {
        let oldestKey = null
        let oldestAt = Number.POSITIVE_INFINITY
        for (const [candidate, value] of sessions) {
          if (value.touchedAt < oldestAt) {
            oldestAt = value.touchedAt
            oldestKey = candidate
          }
        }
        if (oldestKey !== null) sessions.delete(oldestKey)
      }
    }
    state.touchedAt = Date.now()
    return state
  }

  const record = (entry) => {
    recent.push(entry)
    if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT)
  }

  /**
   * The whale's optimizer.
   *
   * `llm` and `agentDefaultModel` are host services: the optimizer is handed
   * getters, not values, because both services can appear after `apply()` on a
   * cold boot and disappear on a re-provision.
   */
  const optimizer = createOptimizer({
    getLlm: () => {
      try {
        return ctx.get('llm')
      } catch {
        return null
      }
    },
    getSelection: () => {
      try {
        return ctx.get('agentDefaultModel')?.currentSelection?.() ?? null
      } catch {
        return null
      }
    },
    currentConfig,
    log,
  })

  /** Where the settings page writes: `~/.dsh/tsc-max/config.json`, merged over the patch row. */
  const configStore = {
    read: () => readOverrides(),
    write: (patch) => writeOverrides(patch),
    reset: () => clearOverrides(),
    file: () => defaultOverridesPath(),
  }

  const onPreStep = async (payload, next) => {
    let cfg
    try {
      cfg = currentConfig()
    } catch {
      return next()
    }
    if (!cfg.enabled) return next()

    const decision = await next()
    if (!decision || decision.kind !== 'enter') return decision

    try {
      stats.steps += 1
      stats.lastStepAt = Date.now()

      const agent = payload?.agent
      const agentId = agent?.id ? String(agent.id) : ''
      const turn = Number.isFinite(payload?.turn) ? payload.turn : 0
      const workspaceDir = resolveWorkspace(ctx, agent)
      const preset = resolvePreset(ctx, agent)
      const loaded = loadRules({ config: cfg, workspaceDir })
      for (const problem of loaded.errors) log('warn', `规则文件: ${problem}`)

      const plan = planInjection({
        messages: decision.messages,
        rules: loaded.rules,
        config: cfg,
        turn,
        workspaceDir,
        preset,
        agentId,
        historyText: historyTextFromMessages(deriveHistory(agent)),
        state: stateFor(agentId),
      })

      if (!plan.changed) {
        const skipped = plan.skipped ?? []
        stats.skipped += skipped.length
        if (skipped.length > 0 || loaded.rules.length > 0) {
          log('debug', `未注入（${plan.reason ?? '-'}）：${skipped.map((item) => `${item.id}=${item.reason}`).join('; ') || '无跳过项'}`)
        }
        return decision
      }

      const state = stateFor(agentId)
      for (const item of plan.applied) state.injected.set(item.id, { rev: item.rev, turn })
      while (state.injected.size > MAX_INJECTED_PER_SESSION) {
        const firstKey = state.injected.keys().next().value
        if (firstKey === undefined) break
        state.injected.delete(firstKey)
      }

      stats.injected += plan.applied.length
      stats.skipped += plan.skipped?.length ?? 0
      record({
        at: new Date().toISOString(),
        turn,
        agentId,
        workspaceDir,
        preset,
        ids: plan.applied.map((item) => item.id),
        chars: plan.chars,
        candidateChars: plan.candidateChars,
        truncated: plan.applied.some((item) => item.truncated),
      })
      log('info', `注入 ${plan.applied.map((item) => item.id).join(',')} (+${plan.chars} 字符, turn ${turn}, ws=${workspaceDir || '?'})`)
      return { ...decision, messages: plan.messages }
    } catch (error) {
      stats.errors += 1
      stats.lastError = errorText(error)
      fileLog(`error pre-step: ${stats.lastError}`)
      log('warn', `注入流程异常，已跳过本轮: ${error?.message ?? error}`)
      return decision
    }
  }

  // 1) the injector itself
  try {
    ctx.effect(() => {
      const off = ctx.on('agent/pre-step', onPreStep)
      health.preStep = true
      fileLog('agent/pre-step 已注册')
      return () => {
        health.preStep = false
        try {
          off?.()
        } catch {
          /* dispose best effort */
        }
      }
    }, 'dsh-tsc-max: pre-step')
  } catch (error) {
    health.startupError = errorText(error)
    fileLog(`error apply: ${health.startupError}`)
    log('warn', `无法注册 agent/pre-step: ${error?.message ?? error}`)
    return
  }

  // 2) the status route — registered after the listener, and non-fatal on failure
  const statusPayload = () => {
    const cfg = currentConfig()
    const loaded = loadRules({ config: { ...cfg, createRulesFile: false }, workspaceDir: '', ensureFile: false })
    return {
      plugin: PLUGIN_TITLE,
      name: PLUGIN_NAME,
      version: PLUGIN_VERSION,
      loaded: health.preStep,
      enabled: cfg.enabled,
      startedAt: new Date(startedAt).toISOString(),
      node: process.version,
      health,
      stats,
      config: {
        enabled: cfg.enabled,
        rulesPath: cfg.rulesPath,
        projectRulesName: cfg.projectRulesName,
        maxAppendedChars: cfg.maxAppendedChars,
        maxRulesPerSubmit: cfg.maxRulesPerSubmit,
        dedupe: cfg.dedupe,
        logLevel: cfg.logLevel,
        logLevels: LOG_LEVELS,
      },
      rules: {
        count: loaded.rules.length,
        ids: loaded.rules.slice(0, 50).map((rule) => ({
          id: rule.id,
          enabled: rule.enabled,
          priority: rule.priority,
          origin: rule.origin,
          dedupe: rule.dedupe || cfg.dedupe,
          rev: rule.rev,
          trigger: rule.trigger.mode,
          workspaces: rule.scope.workspaces,
        })),
        files: loaded.files,
        errors: loaded.errors.slice(0, 20),
      },
      summary: { steps: stats.steps, injected: stats.injected, skipped: stats.skipped, errors: stats.errors },
      optimize: {
        available: optimizer.available(),
        modes: OPTIMIZE_MODES,
        config: cfg.optimize,
        stats: apiRef.current?.state?.optimize ?? null,
      },
      clientSeen: apiRef.current?.state?.clientSeen ?? null,
      clientModule: clientModuleInfo(ctx),
      clientBeacons: apiRef.current?.state?.clientBeacons ?? [],
      recent,
    }
  }

  // 2) + 3) the HTTP surface: the read-only status page and the rules API (the
  // only write path for the rules file, used by the composer UI). Both wait for
  // the host's Web server instead of probing it once — see mountRoutes().
  try {
    const rulesApi = createRulesApi({
      currentConfig: () => currentConfig(),
      optimize: optimizer,
      configStore,
      log: (level, message) => {
        fileLog(`${level}: ${message}`)
        log(level === 'warn' ? 'warn' : 'info', message)
      },
    })
    apiRef.current = rulesApi
    mountRoutes(ctx, {
      log,
      health,
      rulesApi,
      statusHandler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(statusPayload(), null, 2))
      },
    })
  } catch (error) {
    log('warn', `HTTP 路由挂载失败: ${error?.message ?? error}`)
  }

  fileLog(
    `--- apply() 完成: preStep=${health.preStep} status=${health.routes.status} api=${health.routes.api} rulesPath=${currentConfig().rulesPath}`,
  )
  if (!health.routes.status || !health.routes.api) {
    // 冷启动时 webServer 往往还没提供：路由会在服务出现后自行补挂。
    // 这里留一条 warn，避免「日志显示 apply 完成、页面上却什么都没有」再次成为黑盒。
    log('warn', 'HTTP 路由暂未挂载（等待 webServer 服务），状态接口会随后补挂')
  }
}

/** Exposed for tests and for scripts/simulate.mjs (no host required). */
export { normalizeConfig, planInjection, loadRules, historyTextFromMessages }
