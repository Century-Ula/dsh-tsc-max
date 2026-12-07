import assert from 'node:assert/strict'
import test from 'node:test'

import {
  alreadyInjected,
  blockFor,
  chooseTarget,
  composeInjection,
  dedupeByContent,
  findInjected,
  hasTextBlock,
  markerFor,
  mergeIntoMessage,
  truncateText,
} from '../lib/merge.js'
import { normalizeRule } from '../lib/rules.js'
import { normalizeSpace } from '../lib/match.js'

const compiled = (raw) => {
  const result = normalizeRule({ id: 'demo', text: 'demo body', ...raw })
  assert.equal(result.ok, true)
  return result.rule
}

const userMessage = (text, extra = {}) => ({
  id: 'msg-1',
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
  ...extra,
})

test('chooseTarget picks the last user-sourced text message', () => {
  const messages = [
    { id: 'm0', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'hi' }] },
    userMessage('第一个'),
    userMessage('第二个', { id: 'msg-2' }),
  ]
  const target = chooseTarget(messages)
  assert.equal(target.index, 2)
  assert.equal(target.message.id, 'msg-2')
})

test('chooseTarget ignores synthetic step-tail messages from other plugins', () => {
  const messages = [
    userMessage('真实提交', { id: 'real' }),
    { id: 'tail', role: 'user', source: { kind: 'dsh-ops:step-tail' }, content: [{ type: 'text', text: '验收脚本尾巴' }] },
  ]
  const target = chooseTarget(messages)
  assert.equal(target.index, 0)
  assert.equal(target.message.id, 'real')
})

test('chooseTarget falls back to any user message when no user-sourced one exists', () => {
  const messages = [{ id: 'x', role: 'user', source: { kind: 'dsh-ops:step-tail' }, content: [{ type: 'text', text: 'tail' }] }]
  const target = chooseTarget(messages)
  assert.equal(target.index, 0)
})

test('chooseTarget returns null for a non-user batch', () => {
  assert.equal(chooseTarget([{ role: 'assistant', content: [] }]), null)
  assert.equal(chooseTarget([]), null)
  assert.equal(chooseTarget(null), null)
})

test('mergeIntoMessage copies the message and never mutates the original', () => {
  const original = userMessage('原文', {
    content: [{ type: 'text', text: '原文' }, { type: 'image', attachment: { attachmentId: 'img-1' } }],
  })
  const snapshot = JSON.parse(JSON.stringify(original))
  const merged = mergeIntoMessage(original, '\n\n[block]')

  assert.deepEqual(original, snapshot)
  assert.notEqual(merged, original)
  assert.equal(merged.id, original.id)
  assert.equal(merged.source.kind, 'user')
  assert.equal(merged.content.length, original.content.length + 1)
  assert.equal(merged.content[0].text, '原文')
  assert.equal(merged.content[1].type, 'image')
  assert.equal(merged.content[merged.content.length - 1].text, '\n\n[block]')
  assert.equal(hasTextBlock(merged), true)
})

test('markers round-trip through findInjected and alreadyInjected', () => {
  const rule = compiled({ id: 'json-rule' })
  const text = `用户原文${blockFor(rule, '正文')}`
  assert.equal(markerFor(rule), `[dsh-tsc-max:json-rule#${rule.rev}]`)
  assert.equal(findInjected(text).get('json-rule').has(rule.rev), true)
  assert.equal(alreadyInjected(text, rule), true)
  assert.equal(alreadyInjected(text, { ...rule, rev: '00000000' }), false)
  assert.equal(alreadyInjected('什么都没有', rule), false)
})

test('findInjected tolerates a marker without a revision', () => {
  const found = findInjected('[dsh-tsc-max:legacy]')
  assert.equal(found.get('legacy').has(''), true)
  assert.equal(alreadyInjected('[dsh-tsc-max:legacy]', { id: 'legacy', rev: 'abcdef12' }), true)
})

test('truncateText is explicit and bounded', () => {
  assert.equal(truncateText('short', 100), 'short')
  const cut = truncateText('x'.repeat(200), 60)
  assert.equal(cut.length <= 60, true)
  assert.equal(cut.endsWith('…[dsh-tsc-max:truncated]'), true)
  assert.equal(truncateText('anything', 0), '')
})

test('dedupeByContent keeps the first (highest priority) of two identical bodies', () => {
  const first = compiled({ id: 'a', text: '一样的内容' })
  const second = compiled({ id: 'b', text: '一样的内容  ' })
  const third = compiled({ id: 'c', text: '不同的内容' })
  assert.deepEqual(dedupeByContent([first, second, third]).map((rule) => rule.id), ['a', 'c'])
})

test('composeInjection orders blocks and joins them with the rule separator', () => {
  const a = compiled({ id: 'a', text: '第一段', priority: 10 })
  const b = compiled({ id: 'b', text: '第二段', priority: 5 })
  const composed = composeInjection([a, b], { maxAppendedChars: 8000, maxRulesPerSubmit: 8 })
  assert.equal(composed.applied.length, 2)
  // the leading separator keeps the block visually separate from the user's text
  assert.equal(composed.text.startsWith('\n\n[dsh-tsc-max:a#'), true)
  assert.equal(composed.text.indexOf('a#') < composed.text.indexOf('b#'), true)
  assert.equal(composed.chars, composed.text.length)
})

test('normalizeSpace collapses whitespace for the duplicate-text guard', () => {
  assert.equal(normalizeSpace('  始终\n\n输出   合法 JSON。 '), '始终 输出 合法 JSON。')
})
