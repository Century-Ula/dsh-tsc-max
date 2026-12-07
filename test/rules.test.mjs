import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  clearRulesCache,
  ensureRulesFile,
  loadRules,
  normalizeRule,
  parseRulesText,
  ruleRevision,
} from '../lib/rules.js'
import { DEFAULT_CONFIG, defaultRulesPath, normalizeConfig } from '../lib/config.js'

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-max-rules-'))

const ruleJson = (overrides = {}) => ({
  id: 'demo',
  text: '始终输出合法 JSON。',
  ...overrides,
})

test('normalizeRule fills defaults and computes a stable revision', () => {
  const first = normalizeRule(ruleJson())
  const second = normalizeRule(ruleJson())
  assert.equal(first.ok, true)
  assert.equal(first.rule.enabled, true)
  assert.equal(first.rule.priority, 0)
  assert.equal(first.rule.dedupe, '')
  assert.equal(first.rule.separator, '\n\n')
  assert.equal(first.rule.trigger.mode, 'any')
  assert.equal(first.rule.rev, ruleRevision('始终输出合法 JSON。'))
  assert.equal(first.rule.rev, second.rule.rev)
  assert.match(first.rule.rev, /^[0-9a-f]{8}$/)
})

test('normalizeRule lowercases keywords so matching stays case-insensitive', () => {
  const result = normalizeRule(ruleJson({ trigger: { keywords: ['JSON', 'Api'], exclude: ['STOP'] } }))
  assert.equal(result.ok, true)
  assert.deepEqual(result.rule.trigger.keywords, ['json', 'api'])
  assert.deepEqual(result.rule.trigger.exclude, ['stop'])
})

test('normalizeRule rejects unusable rules with a reason', () => {
  assert.equal(normalizeRule(null).ok, false)
  assert.equal(normalizeRule({ text: 'x' }).ok, false)
  assert.equal(normalizeRule({ id: 'Bad Id', text: 'x' }).ok, false)
  assert.equal(normalizeRule({ id: 'demo', text: '   ' }).ok, false)
  assert.equal(normalizeRule({ id: 'demo', text: 'x'.repeat(20_001) }).ok, false)
  assert.match(normalizeRule({ id: 'demo' }).reason, /text 为空/)
})

test('normalizeRule keeps the rule when one regex is invalid', () => {
  const result = normalizeRule(ruleJson({ trigger: { regex: ['([unclosed', '\\bjson\\b'] } }))
  assert.equal(result.ok, true)
  assert.equal(result.rule.trigger.regexps.length, 1)
  assert.equal(result.rule.warnings.length, 1)
  assert.match(result.rule.warnings[0], /正则无法编译/)
})

test('parseRulesText accepts both the object and the bare-array form', () => {
  const objectForm = parseRulesText(JSON.stringify({ version: 1, rules: [ruleJson()] }))
  const arrayForm = parseRulesText(JSON.stringify([ruleJson()]))
  assert.equal(objectForm.rules.length, 1)
  assert.equal(arrayForm.rules.length, 1)
  assert.equal(objectForm.errors.length, 0)
})

test('parseRulesText reports a broken document instead of throwing', () => {
  const result = parseRulesText('{ not json ')
  assert.equal(result.ok, false)
  assert.equal(result.rules.length, 0)
  assert.match(result.errors[0], /JSON 解析失败/)
})

test('parseRulesText skips one bad rule and keeps the rest', () => {
  const result = parseRulesText(
    JSON.stringify({ rules: [ruleJson(), { id: 'broken' }, ruleJson({ id: 'second' })] }),
  )
  assert.equal(result.rules.length, 2)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /broken/)
})

test('parseRulesText honours a file-level enabled:false', () => {
  const result = parseRulesText(JSON.stringify({ enabled: false, rules: [ruleJson()] }))
  assert.equal(result.enabled, false)
  assert.equal(result.rules.length, 1)
})

test('loadRules merges global and project rules, project wins on the same id', () => {
  clearRulesCache()
  const dir = tempDir()
  const globalFile = path.join(dir, 'rules.json')
  const workspace = path.join(dir, 'workspace')
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(
    globalFile,
    JSON.stringify({ rules: [ruleJson({ id: 'shared', text: 'global 版本' }), ruleJson({ id: 'only-global' })] }),
  )
  fs.writeFileSync(
    path.join(workspace, DEFAULT_CONFIG.projectRulesName),
    JSON.stringify({ rules: [ruleJson({ id: 'shared', text: 'project 版本' })] }),
  )
  const config = normalizeConfig({ rulesPath: globalFile, createRulesFile: false })
  const loaded = loadRules({ config, workspaceDir: workspace })
  const byId = new Map(loaded.rules.map((rule) => [rule.id, rule]))
  assert.equal(loaded.rules.length, 2)
  assert.equal(byId.get('shared').text, 'project 版本')
  assert.equal(byId.get('shared').origin, 'project')
  assert.equal(byId.get('only-global').origin, 'global')
})

test('loadRules reports a broken file and recovers after the fix', () => {
  clearRulesCache()
  const dir = tempDir()
  const file = path.join(dir, 'rules.json')
  fs.writeFileSync(file, '{ broken')
  const config = normalizeConfig({ rulesPath: file, createRulesFile: false })

  const first = loadRules({ config })
  assert.equal(first.rules.length, 0)
  assert.equal(first.errors.length, 1)

  fs.writeFileSync(file, JSON.stringify({ rules: [ruleJson()] }))
  const second = loadRules({ config })
  assert.equal(second.rules.length, 1)
  assert.equal(second.errors.length, 0)
})

test('loadRules tolerates a missing file', () => {
  clearRulesCache()
  const dir = tempDir()
  const config = normalizeConfig({ rulesPath: path.join(dir, 'nope.json'), createRulesFile: false })
  const loaded = loadRules({ config })
  assert.equal(loaded.rules.length, 0)
  assert.equal(loaded.errors.length, 0)
})

test('ensureRulesFile writes the template once and never clobbers edits', () => {
  clearRulesCache()
  const dir = tempDir()
  const file = path.join(dir, 'nested', 'rules.json')
  const first = ensureRulesFile(file)
  assert.equal(first.created, true)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).rules.length, 1)
  fs.writeFileSync(file, JSON.stringify({ rules: [] }))
  const second = ensureRulesFile(file)
  assert.equal(second.created, false)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).rules.length, 0)
})

test('rules sort by priority desc then id', () => {
  clearRulesCache()
  const dir = tempDir()
  const file = path.join(dir, 'rules.json')
  fs.writeFileSync(
    file,
    JSON.stringify({
      rules: [
        ruleJson({ id: 'b', priority: 5 }),
        ruleJson({ id: 'a', priority: 5 }),
        ruleJson({ id: 'c', priority: 50 }),
      ],
    }),
  )
  const loaded = loadRules({ config: normalizeConfig({ rulesPath: file, createRulesFile: false }) })
  assert.deepEqual(loaded.rules.map((rule) => rule.id), ['c', 'a', 'b'])
})

test('default rules path lives under ~/.dsh/tsc-max', () => {
  assert.match(defaultRulesPath().replace(/\\/g, '/'), /\/\.dsh\/tsc-max\/rules\.json$/)
})
