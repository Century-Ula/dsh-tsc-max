/**
 * dsh-TSC-MAX — one submission, start to finish.
 *
 * `planInjection` is the whole decision in one pure function: give it the
 * messages the host is about to enter, the rules, the config and the session
 * facts, and it returns either "nothing to do" or a new message array plus a
 * record of what was applied and what was skipped (and why). `index.js` only
 * supplies the I/O around it, which keeps every rule of the plugin testable
 * without a host.
 */
import { candidateText, normalizeSpace, scopeAccepts, textOfMessage, triggerAccepts } from './match.js'
import { alreadyInjected, chooseTarget, composeInjection, dedupeByContent, mergeIntoMessage } from './merge.js'

const isUserSourced = (message) => {
  if (!message || message.role !== 'user') return false
  const kind = message.source && typeof message.source === 'object' ? message.source.kind : undefined
  return kind === 'user'
}

/** Text of every user-sourced message in the session history. */
export function historyTextFromMessages(messages) {
  if (!Array.isArray(messages)) return ''
  const parts = []
  for (const message of messages) {
    if (!isUserSourced(message)) continue
    const text = textOfMessage(message)
    if (text !== '') parts.push(text)
  }
  return parts.join('\n')
}

const sessionRecord = (state, id) => {
  if (!state || !(state.injected instanceof Map)) return undefined
  return state.injected.get(id)
}

/**
 * Decide what to inject for one submission.
 *
 * Input:
 *   messages      — the array the host proposes to enter (`decision.messages`)
 *   rules         — normalized rules, priority-descending
 *   config        — normalized config (`normalizeConfig`)
 *   turn          — current turn number
 *   workspaceDir  — session cwd, '' when unknown
 *   preset        — agent preset id, '' when unknown
 *   agentId       — agent/session id
 *   historyText   — user-sourced text already in the session log
 *   state         — `{ injected: Map<ruleId, { rev, turn }> }` for this session
 *
 * Output:
 *   `{ changed: false, reason }` — nothing was merged
 *   `{ changed: true, messages, applied, skipped, text, targetIndex }`
 */
export function planInjection(input = {}) {
  const messages = Array.isArray(input.messages) ? input.messages : []
  const rules = Array.isArray(input.rules) ? input.rules : []
  const config = input.config ?? {}
  const turn = Number.isFinite(input.turn) ? input.turn : 0
  const workspaceDir = input.workspaceDir ?? ''
  const preset = input.preset ?? ''
  const agentId = input.agentId ?? ''
  const historyText = input.historyText ?? ''
  const state = input.state ?? null

  if (messages.length === 0) return { changed: false, reason: '本轮没有进入的消息' }
  if (rules.length === 0) return { changed: false, reason: '没有可用规则' }

  const submitted = candidateText(messages)
  if (submitted.trim() === '') return { changed: false, reason: '本轮没有文本内容（纯附件消息不追加）' }

  // Everything already visible to the model, including anything the user pasted
  // by hand — a rule the user already typed does not need to be typed twice.
  const visible = `${historyText}\n${submitted}`
  const visibleFlat = normalizeSpace(visible)
  const context = { text: submitted, workspaceDir, preset, agentId }
  const matched = []
  const skipped = []

  for (const rule of rules) {
    if (rule.enabled === false) continue
    if (!triggerAccepts(rule.trigger, submitted)) continue
    if (!scopeAccepts(rule.scope, context)) {
      // Worth reporting: "the trigger fired but this workspace is out of scope"
      // is the single most common "why doesn't my rule work here" question.
      skipped.push({ id: rule.id, reason: '不满足作用范围（workspace/preset/agent）' })
      continue
    }
    const mode = rule.dedupe || config.dedupe || 'once'
    if (mode === 'once') {
      if (alreadyInjected(visible, rule)) {
        skipped.push({ id: rule.id, reason: '本会话已注入过（once）' })
        continue
      }
      const record = sessionRecord(state, rule.id)
      if (record && record.rev === rule.rev) {
        skipped.push({ id: rule.id, reason: '本会话已注入过（进程内记账）' })
        continue
      }
    } else if (mode === 'turn') {
      const record = sessionRecord(state, rule.id)
      if (record && record.turn === turn && record.rev === rule.rev) {
        skipped.push({ id: rule.id, reason: `第 ${turn} 轮已注入过（turn）` })
        continue
      }
    }
    const body = normalizeSpace(rule.text)
    if (body.length >= 8 && visibleFlat.includes(body)) {
      skipped.push({ id: rule.id, reason: '消息里已包含该内容，不重复追加' })
      continue
    }
    matched.push(rule)
  }

  const unique = dedupeByContent(matched)
  if (unique.length === 0) {
    return { changed: false, reason: '没有命中的规则', skipped, candidateChars: submitted.length }
  }

  const composed = composeInjection(unique, {
    maxAppendedChars: config.maxAppendedChars,
    maxRulesPerSubmit: config.maxRulesPerSubmit,
  })
  if (composed.text === '' || composed.applied.length === 0) {
    return { changed: false, reason: '预算不足，未追加任何内容', skipped: [...skipped, ...composed.skipped], candidateChars: submitted.length }
  }

  const target = chooseTarget(messages)
  if (target === null) {
    return { changed: false, reason: '找不到可追加的用户消息', skipped, candidateChars: submitted.length }
  }

  const next = messages.slice()
  next[target.index] = mergeIntoMessage(target.message, composed.text)

  return {
    changed: true,
    messages: next,
    text: composed.text,
    applied: composed.applied,
    skipped: [...skipped, ...composed.skipped],
    targetIndex: target.index,
    targetId: target.message?.id ?? null,
    candidateChars: submitted.length,
    chars: composed.chars,
  }
}
