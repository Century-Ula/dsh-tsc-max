import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeConfig } from '../lib/config.js'
import { blockFor, markerFor } from '../lib/merge.js'
import { historyTextFromMessages, planInjection } from '../lib/plan.js'
import { normalizeRule } from '../lib/rules.js'

const rule = (raw) => {
  const result = normalizeRule(raw)
  assert.equal(result.ok, true, result.reason)
  return result.rule
}

const jsonRule = rule({ id: 'json', text: '始终输出合法 JSON，不要解释。', trigger: { keywords: ['json'] } })

const userMessage = (text, extra = {}) => ({
  id: 'msg-1',
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
  ...extra,
})

const baseConfig = (overrides = {}) => normalizeConfig({ dedupe: 'once', ...overrides })

test('a matching submission gets the block appended after the original text', () => {
  const messages = [userMessage('帮我把这个转成 JSON')]
  const result = planInjection({
    messages,
    rules: [jsonRule],
    config: baseConfig(),
    turn: 1,
    workspaceDir: 'C:/SSP/E',
    agentId: 'session-1',
  })

  assert.equal(result.changed, true)
  assert.equal(result.messages.length, 1)
  const merged = result.messages[0]
  assert.equal(merged.id, 'msg-1')
  assert.equal(merged.content[0].text, '帮我把这个转成 JSON')
  const appended = merged.content[merged.content.length - 1]
  assert.equal(appended.type, 'text')
  assert.equal(appended.text.includes(markerFor(jsonRule)), true)
  assert.equal(appended.text.includes('始终输出合法 JSON'), true)

  // the input array and its message are untouched
  assert.equal(messages[0].content.length, 1)
})

test('a non-matching submission is left exactly as it was', () => {
  const messages = [userMessage('帮我写一首关于秋天的诗')]
  const result = planInjection({ messages, rules: [jsonRule], config: baseConfig(), turn: 1 })
  assert.equal(result.changed, false)
  assert.equal(result.reason, '没有命中的规则')
  assert.equal(result.messages, undefined)
})

test('an empty rule set means no work at all', () => {
  const result = planInjection({ messages: [userMessage('json')], rules: [], config: baseConfig() })
  assert.equal(result.changed, false)
  assert.match(result.reason, /没有可用规则/)
})

test('dedupe once skips a rule already present in the history', () => {
  const historyText = `很久以前${blockFor(jsonRule, '始终输出合法 JSON，不要解释。')}`
  const result = planInjection({
    messages: [userMessage('再来一次 JSON')],
    rules: [jsonRule],
    config: baseConfig(),
    turn: 3,
    historyText,
  })
  assert.equal(result.changed, false)
  assert.equal(result.skipped.some((item) => /once/.test(item.reason)), true)
})

test('dedupe once skips a rule recorded for this session', () => {
  const state = { injected: new Map([[jsonRule.id, { rev: jsonRule.rev, turn: 1 }]]) }
  const result = planInjection({ messages: [userMessage('JSON')], rules: [jsonRule], config: baseConfig(), turn: 2, state })
  assert.equal(result.changed, false)
  assert.equal(result.skipped.some((item) => /记账/.test(item.reason)), true)
})

test('dedupe always injects on every matching submission', () => {
  const always = rule({ id: 'always', text: '每次都加这句。', dedupe: 'always', trigger: { keywords: ['json'] } })
  const state = { injected: new Map([[always.id, { rev: always.rev, turn: 1 }]]) }
  const result = planInjection({
    messages: [userMessage('JSON 再转一次')],
    rules: [always],
    config: baseConfig(),
    turn: 2,
    state,
  })
  assert.equal(result.changed, true)
  assert.equal(result.applied.length, 1)
})

test('dedupe turn injects once per turn', () => {
  const perTurn = rule({ id: 'per-turn', text: '每轮只加一次。', dedupe: 'turn', trigger: { keywords: ['json'] } })
  const state = { injected: new Map([[perTurn.id, { rev: perTurn.rev, turn: 4 }]]) }
  const sameTurn = planInjection({ messages: [userMessage('JSON')], rules: [perTurn], config: baseConfig(), turn: 4, state })
  assert.equal(sameTurn.changed, false)
  const nextTurn = planInjection({ messages: [userMessage('JSON')], rules: [perTurn], config: baseConfig(), turn: 5, state })
  assert.equal(nextTurn.changed, true)
})

test('a rule the user already typed is not appended again', () => {
  const pasted = rule({ id: 'pasted', text: '始终输出合法 JSON，不要解释。', trigger: { mode: 'always' } })
  const result = planInjection({
    messages: [userMessage('帮我转 JSON，注意：始终输出合法 JSON，不要解释。')],
    rules: [pasted],
    config: baseConfig(),
    turn: 1,
  })
  assert.equal(result.changed, false)
  assert.equal(result.skipped.some((item) => /已包含该内容/.test(item.reason)), true)
})

test('a message with no text block is never extended', () => {
  const message = { id: 'img', role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment: { attachmentId: 'x' } }] }
  const result = planInjection({ messages: [message], rules: [jsonRule], config: baseConfig(), turn: 1 })
  assert.equal(result.changed, false)
  assert.match(result.reason, /没有文本内容/)
})

test('scope filters the rule out for a foreign workspace', () => {
  const scoped = rule({
    id: 'scoped',
    text: '这个工作区才加。',
    trigger: { mode: 'always' },
    scope: { workspaces: ['C:/SSP/E'] },
  })
  const inside = planInjection({ messages: [userMessage('hi')], rules: [scoped], config: baseConfig(), workspaceDir: 'C:/SSP/E/x' })
  assert.equal(inside.changed, true)
  const outside = planInjection({ messages: [userMessage('hi')], rules: [scoped], config: baseConfig(), workspaceDir: 'D:/elsewhere' })
  assert.equal(outside.changed, false)
})

test('the budget is enforced before anything is merged', () => {
  const result = planInjection({
    messages: [userMessage('json')],
    rules: [jsonRule],
    config: normalizeConfig({ maxAppendedChars: 200, maxRulesPerSubmit: 8 }),
  })
  // the rule body plus markers fits easily; force a squeeze with an oversized body
  assert.equal(result.changed, true)
  const huge = rule({ id: 'huge', text: 'x'.repeat(5000), trigger: { mode: 'always' }, separator: '' })
  const squeezed = planInjection({
    messages: [userMessage('json')],
    rules: [huge],
    config: normalizeConfig({ maxAppendedChars: 200, maxRulesPerSubmit: 8 }),
  })
  assert.equal(squeezed.changed, true)
  assert.equal(squeezed.messages[0].content.at(-1).text.length <= 200, true)
})

test('historyTextFromMessages only reads user-sourced text', () => {
  const history = [
    userMessage('用户说的', { id: 'u1' }),
    { id: 'a1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '模型说的' }] },
    { id: 't1', role: 'user', source: { kind: 'dsh-ops:step-tail' }, content: [{ type: 'text', text: '别人的尾巴' }] },
  ]
  const text = historyTextFromMessages(history)
  assert.equal(text, '用户说的')
  assert.equal(historyTextFromMessages(null), '')
})

test('two rules with identical bodies contribute one block', () => {
  const a = rule({ id: 'a', text: '同一句话。', trigger: { mode: 'always' }, priority: 10 })
  const b = rule({ id: 'b', text: '同一句话。', trigger: { mode: 'always' }, priority: 5 })
  const result = planInjection({ messages: [userMessage('hi')], rules: [a, b], config: baseConfig() })
  assert.equal(result.changed, true)
  assert.deepEqual(result.applied.map((item) => item.id), ['a'])
})
