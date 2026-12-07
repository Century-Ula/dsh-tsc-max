/**
 * Configuration contract: the patch row, the settings-page override layer, and the
 * normalization that sits between them.
 *
 * The rule this protects: a half-written override may never break a submission.
 * Every field is clamped or falls back, and a corrupt overrides file is "no
 * overrides" rather than an exception inside `agent/pre-step`.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_CONFIG,
  DEDUPE_MODES,
  LOG_LEVELS,
  OPTIMIZE_MODES,
  PLUGIN_VERSION,
  clearOverrides,
  defaultOverridesPath,
  defaultRulesPath,
  normalizeConfig,
  normalizeModelOverride,
  readOverrides,
  writableConfigPatch,
  writeOverrides,
} from '../lib/config.js'

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tscm-config-'))

test('normalizeConfig fills every field from defaults', () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.enabled, true)
  assert.equal(config.dedupe, DEFAULT_CONFIG.dedupe)
  assert.equal(config.logLevel, DEFAULT_CONFIG.logLevel)
  assert.equal(config.maxAppendedChars, DEFAULT_CONFIG.maxAppendedChars)
  assert.equal(config.maxRulesPerSubmit, DEFAULT_CONFIG.maxRulesPerSubmit)
  assert.equal(config.optimize.mode, 'enhance') // v3.4.0：默认交付五段式增强结果
  assert.equal(config.optimize.model, null)
  assert.equal(config.rulesPath, defaultRulesPath())
  assert.match(PLUGIN_VERSION, /^\d+\.\d+\.\d+$/)
})

test('malformed values are clamped instead of thrown', () => {
  const config = normalizeConfig({
    enabled: 'nope',
    dedupe: 'sometimes',
    logLevel: 'trace',
    maxAppendedChars: -5,
    maxRulesPerSubmit: 9999,
    optimize: { mode: 'rewrite-this', maxChars: 1, maxTokens: 1e9, temperature: 9, timeoutMs: 1 },
  })
  assert.equal(config.enabled, true, '不认识的真假值回落到默认（true）')
  assert.ok(DEDUPE_MODES.includes(config.dedupe))
  assert.ok(LOG_LEVELS.includes(config.logLevel))
  assert.ok(config.maxAppendedChars >= 200)
  assert.ok(config.maxRulesPerSubmit <= 64)
  assert.ok(OPTIMIZE_MODES.includes(config.optimize.mode))
  assert.ok(config.optimize.maxChars >= 200)
  assert.ok(config.optimize.maxTokens <= 32_000)
  assert.ok(config.optimize.temperature <= 2)
  assert.ok(config.optimize.timeoutMs >= 5_000)
})

test('the settings layer wins over the patch row, field by field', () => {
  const config = normalizeConfig(
    { enabled: true, dedupe: 'once', optimize: { mode: 'polish', maxTokens: 900 } },
    { enabled: false, optimize: { mode: 'tighten' } },
  )
  assert.equal(config.enabled, false)
  assert.equal(config.dedupe, 'once', '没被覆盖的字段继续来自 patch')
  assert.equal(config.optimize.mode, 'tighten')
  assert.equal(config.optimize.maxTokens, 900, 'optimize 是深合并，不是整块替换')
})

test('DSH_TSC_MAX=0 is a process-wide kill switch', () => {
  const previous = process.env.DSH_TSC_MAX
  try {
    process.env.DSH_TSC_MAX = '0'
    assert.equal(normalizeConfig({ enabled: true }).enabled, false)
    process.env.DSH_TSC_MAX = '1'
    assert.equal(normalizeConfig({ enabled: false }).enabled, true)
  } finally {
    if (previous === undefined) delete process.env.DSH_TSC_MAX
    else process.env.DSH_TSC_MAX = previous
  }
})

test('a model override needs both halves', () => {
  assert.deepEqual(normalizeModelOverride({ provider: ' p ', model: ' m ' }), { provider: 'p', model: 'm' })
  assert.equal(normalizeModelOverride(null), null)
  assert.equal(normalizeModelOverride({ provider: 'p' }), null)
  assert.equal(normalizeModelOverride({ provider: '', model: 'm' }), null)
  assert.equal(normalizeModelOverride('p/m'), null)
  assert.deepEqual(normalizeConfig({ optimize: { model: { provider: 'a', model: 'b' } } }).optimize.model, { provider: 'a', model: 'b' })
})

test('overrides round-trip through a file and merge deeply', () => {
  const dir = tempDir()
  const file = path.join(dir, 'nested', 'config.json')
  try {
    assert.deepEqual(readOverrides(file), {}, '文件不存在就是「没有覆盖」')
    writeOverrides({ enabled: false, optimize: { mode: 'tighten' } }, file)
    writeOverrides({ optimize: { maxChars: 4000 } }, file)
    const stored = readOverrides(file)
    assert.equal(stored.enabled, false)
    assert.deepEqual(stored.optimize, { mode: 'tighten', maxChars: 4000 })
    assert.equal(fs.existsSync(`${file}.${process.pid}.tmp`), false, '临时文件必须 rename 掉')

    assert.deepEqual(clearOverrides(file), {})
    assert.equal(fs.existsSync(file), false)
    assert.deepEqual(readOverrides(file), {})
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a corrupt overrides file degrades to "no overrides"', () => {
  const dir = tempDir()
  const file = path.join(dir, 'config.json')
  try {
    fs.writeFileSync(file, '{ not json', 'utf8')
    assert.deepEqual(readOverrides(file), {})
    fs.writeFileSync(file, '["array"]', 'utf8')
    assert.deepEqual(readOverrides(file), {})
    // 坏文件不影响追加注入：归一化只是看不到覆盖值。
    assert.equal(normalizeConfig({ enabled: true }, readOverrides(file)).enabled, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the settings page may only write the whitelisted fields', () => {
  const patch = writableConfigPatch({
    enabled: false,
    logLevel: 'info',
    dedupe: 'always',
    maxAppendedChars: 5000,
    maxRulesPerSubmit: 4,
    optimize: { mode: 'structure', maxChars: 9000, maxTokens: 1500, temperature: 0.5, model: { provider: 'p', model: 'm' }, timeoutMs: 30000 },
    rulesPath: '/etc/passwd',
    projectRulesName: '../../x',
    statusRoute: false,
    createRulesFile: true,
    unknown: 'ignored',
  })
  assert.equal(patch.enabled, false)
  assert.equal(patch.logLevel, 'info')
  assert.equal(patch.dedupe, 'always')
  assert.equal(patch.maxAppendedChars, 5000)
  assert.equal(patch.maxRulesPerSubmit, 4)
  assert.equal(patch.rulesPath, undefined, '规则路径只属于 patch / 规则文件，不给页面改')
  assert.equal(patch.projectRulesName, undefined)
  assert.equal(patch.statusRoute, undefined)
  assert.equal(patch.createRulesFile, undefined)
  assert.equal(patch.unknown, undefined)
  assert.deepEqual(patch.optimize, {
    mode: 'structure',
    maxChars: 9000,
    maxTokens: 1500,
    temperature: 0.5,
    model: { provider: 'p', model: 'm' },
    timeoutMs: 30000,
  })
})

test('illegal enum values are dropped rather than written to disk', () => {
  const patch = writableConfigPatch({ dedupe: 'whenever', logLevel: 'loud', optimize: { mode: 'shuffle' } })
  assert.deepEqual(patch, {})
})
