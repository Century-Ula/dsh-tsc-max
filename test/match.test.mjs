import assert from 'node:assert/strict'
import test from 'node:test'

import {
  candidateText,
  globToRegExp,
  normalizePath,
  pathMatches,
  ruleMatches,
  scopeAccepts,
  textOfMessage,
  triggerAccepts,
} from '../lib/match.js'
import { composeInjection, alreadyInjected, blockFor, findInjected, markerFor } from '../lib/merge.js'
import { normalizeRule } from '../lib/rules.js'

const compiled = (raw) => {
  const result = normalizeRule({ id: 'demo', text: 'demo text body', ...raw })
  assert.equal(result.ok, true)
  return result.rule
}

test('textOfMessage concatenates text blocks and ignores the rest', () => {
  const message = {
    role: 'user',
    content: [
      { type: 'text', text: 'hello' },
      { type: 'image', attachment: { attachmentId: 'a' } },
      { type: 'text', text: 'world' },
    ],
  }
  assert.equal(textOfMessage(message), 'hello\nworld')
  assert.equal(candidateText([message, { role: 'user', content: [] }]), 'hello\nworld')
  assert.equal(candidateText(null), '')
})

test('trigger any: one term is enough', () => {
  const trigger = compiled({ trigger: { mode: 'any', keywords: ['json', '接口'] } }).trigger
  assert.equal(triggerAccepts(trigger, '帮我转成 JSON'), true)
  assert.equal(triggerAccepts(trigger, '写个接口文档'), true)
  assert.equal(triggerAccepts(trigger, '帮我写首诗'), false)
})

test('trigger all: every term must appear', () => {
  const trigger = compiled({ trigger: { mode: 'all', keywords: ['json', '接口'] } }).trigger
  assert.equal(triggerAccepts(trigger, 'JSON 接口'), true)
  assert.equal(triggerAccepts(trigger, 'JSON 文档'), false)
})

test('trigger always: terms are ignored', () => {
  const trigger = compiled({ trigger: { mode: 'always' } }).trigger
  assert.equal(triggerAccepts(trigger, '任何内容'), true)
})

test('trigger with no terms and no always mode never matches', () => {
  const trigger = compiled({ trigger: { mode: 'any' } }).trigger
  assert.equal(triggerAccepts(trigger, '任何内容'), false)
})

test('exclude always vetoes, even in always mode', () => {
  const trigger = compiled({ trigger: { mode: 'always', exclude: ['不要讲json'] } }).trigger
  assert.equal(triggerAccepts(trigger, '随便写'), true)
  assert.equal(triggerAccepts(trigger, '不要讲json，写首诗'), false)
})

test('regex terms match case-insensitively and survive a bad pattern', () => {
  const trigger = compiled({ trigger: { regex: ['\\bAPI\\b', '([broken'] } }).trigger
  assert.equal(triggerAccepts(trigger, '这个 api 怎么调用'), true)
  assert.equal(triggerAccepts(trigger, '这个界面怎么点'), false)
  assert.equal(trigger.regexps.length, 1)
})

test('pathMatches handles exact, prefix and glob patterns', () => {
  assert.equal(pathMatches('C:\\SSP\\E', 'c:/ssp/e'), true)
  assert.equal(pathMatches('C:/SSP/E/dsh-TSC-MAX', 'C:/SSP/E'), true)
  assert.equal(pathMatches('C:/SSP/E2', 'C:/SSP/E'), false)
  // a glob naming a directory also covers its descendants, so `C:/SSP/*` is
  // "anything under C:/SSP" rather than only its immediate children
  assert.equal(pathMatches('C:/SSP/E/dsh-TSC-MAX', 'C:/SSP/*'), true)
  assert.equal(pathMatches('C:/SSP/E/dsh-TSC-MAX/lib', 'C:/SSP/*'), true)
  assert.equal(pathMatches('C:/SSP/E/dsh-TSC-MAX/lib', 'C:/SSP/**'), true)
  assert.equal(pathMatches('D:/elsewhere', 'C:/SSP/*'), false)
  assert.equal(pathMatches('C:/SSP/E', ''), false)
})

test('globToRegExp anchors the whole path', () => {
  assert.equal(globToRegExp('**/vision-forge').test(normalizePath('C:/SSP/E/vision-forge')), true)
  assert.equal(globToRegExp('C:/SSP/E').test(normalizePath('C:/SSP/E2')), false)
})

test('scope: empty dimensions mean unconstrained', () => {
  assert.equal(scopeAccepts({}, { workspaceDir: 'C:/SSP/E' }), true)
  assert.equal(scopeAccepts({ workspaces: [] }, { workspaceDir: '' }), true)
})

test('scope: populated workspaces must accept', () => {
  const scope = { workspaces: ['C:/SSP/E'] }
  assert.equal(scopeAccepts(scope, { workspaceDir: 'C:/SSP/E/vision-forge' }), true)
  assert.equal(scopeAccepts(scope, { workspaceDir: 'D:/other' }), false)
  assert.equal(scopeAccepts(scope, { workspaceDir: '' }), false)
})

test('scope: excludeWorkspaces wins', () => {
  const scope = { workspaces: ['C:/SSP/**'], excludeWorkspaces: ['C:/SSP/E/secret'] }
  assert.equal(scopeAccepts(scope, { workspaceDir: 'C:/SSP/E' }), true)
  assert.equal(scopeAccepts(scope, { workspaceDir: 'C:/SSP/E/secret' }), false)
})

test('scope: preset and agent dimensions', () => {
  assert.equal(scopeAccepts({ presets: ['default'] }, { workspaceDir: '', preset: 'default' }), true)
  assert.equal(scopeAccepts({ presets: ['default'] }, { workspaceDir: '', preset: 'coder' }), false)
  assert.equal(scopeAccepts({ presets: ['default'] }, { workspaceDir: '', preset: '' }), false)
  assert.equal(scopeAccepts({ agents: ['*'] }, { workspaceDir: '', agentId: 'session-1' }), true)
  assert.equal(scopeAccepts({ agents: ['session-*'] }, { workspaceDir: '', agentId: 'session-xyz' }), true)
  assert.equal(scopeAccepts({ agents: ['other'] }, { workspaceDir: '', agentId: 'session-xyz' }), false)
})

test('ruleMatches requires the switch, the trigger and the scope', () => {
  const rule = compiled({ trigger: { keywords: ['json'] }, scope: { workspaces: ['C:/SSP/E'] } })
  const base = { text: '转成 json', workspaceDir: 'C:/SSP/E' }
  assert.equal(ruleMatches(rule, base), true)
  assert.equal(ruleMatches(rule, { ...base, text: '写首诗' }), false)
  assert.equal(ruleMatches(rule, { ...base, workspaceDir: 'D:/elsewhere' }), false)
  assert.equal(ruleMatches({ ...rule, enabled: false }, base), false)
})

test('markers identify rule and revision, and are found again', () => {
  const rule = compiled({})
  const block = blockFor(rule, 'body')
  assert.equal(block.includes(markerFor(rule)), true)
  assert.equal(block.includes('[/dsh-tsc-max:demo]'), true)
  const found = findInjected(`prefix ${block} suffix`)
  assert.equal(found.get('demo').has(rule.rev), true)
  assert.equal(alreadyInjected(block, rule), true)
  assert.equal(alreadyInjected(block, { ...rule, rev: 'deadbeef' }), false)
  assert.equal(alreadyInjected('no marker here', rule), false)
})

test('composeInjection respects the count cap and the character budget', () => {
  const a = compiled({ id: 'a', text: 'aaaa' })
  const b = compiled({ id: 'b', text: 'bbbb' })
  const c = compiled({ id: 'c', text: 'cccc' })

  const capped = composeInjection([a, b, c], { maxRulesPerSubmit: 2, maxAppendedChars: 8000 })
  assert.deepEqual(capped.applied.map((item) => item.id), ['a', 'b'])
  assert.equal(capped.skipped.length, 1)

  // one block is ~54 chars, so a 60-char budget admits exactly one rule
  const tiny = composeInjection([a, b, c], { maxRulesPerSubmit: 8, maxAppendedChars: 60 })
  assert.equal(tiny.applied.length, 1)
  assert.equal(tiny.text.length <= 60, true)
  assert.equal(tiny.skipped.length, 2)
})

test('composeInjection truncates an oversized body with a visible suffix', () => {
  const rule = compiled({ id: 'big', text: 'x'.repeat(500), maxChars: 100 })
  const composed = composeInjection([rule], { maxAppendedChars: 8000, maxRulesPerSubmit: 8 })
  assert.equal(composed.applied.length, 1)
  assert.equal(composed.text.includes('…[dsh-tsc-max:truncated]'), true)
  assert.equal(composed.text.length < 500, true)
})
