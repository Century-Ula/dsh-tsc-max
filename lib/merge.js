/**
 * dsh-TSC-MAX — merging.
 *
 * The merge is deliberately additive and in place:
 *
 *   - the user's own message object is never mutated; a copy is returned
 *   - the copy keeps `id` / `source` / timestamps, so the session log still
 *     records one user message and the loop's "messages are a function of the
 *     log" invariant holds
 *   - every appended rule becomes one text block at the very end, wrapped in a
 *     marker that identifies the rule and its revision
 *
 * The marker is also the dedupe evidence: it survives in the transcript, so a
 * `once` rule is not re-injected in the same session even after a restart.
 */

const PRE = 'dsh-tsc-max:'
const MARKER_PATTERN = /\[dsh-tsc-max:([a-z0-9._-]{1,32})(?:#([0-9a-f]{8}))?\]/g
const TRUNCATED_SUFFIX = '…[dsh-tsc-max:truncated]'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** `[dsh-tsc-max:<id>#<rev>]` — the opening line of one injected block. */
export function markerFor(rule) {
  return `[${PRE}${rule.id}#${rule.rev}]`
}

/** `[/dsh-tsc-max:<id>]` — closes the block so the model sees its boundary. */
export function closingMarkerFor(rule) {
  return `[/${PRE}${rule.id}]`
}

export function blockFor(rule, text = rule.text) {
  return `${markerFor(rule)}\n${text}\n${closingMarkerFor(rule)}`
}

/** Which rules already appear in a piece of text, keyed by id → revisions. */
export function findInjected(text) {
  const found = new Map()
  const source = String(text ?? '')
  MARKER_PATTERN.lastIndex = 0
  let match = MARKER_PATTERN.exec(source)
  while (match !== null) {
    const id = match[1]
    const rev = match[2] ?? ''
    const seen = found.get(id) ?? new Set()
    seen.add(rev)
    found.set(id, seen)
    match = MARKER_PATTERN.exec(source)
  }
  return found
}

/**
 * Is this rule already present in the text?
 *
 * A marker with a different revision means the rule's body was edited since it
 * was injected, so it is allowed in again — that is the point of the revision.
 */
export function alreadyInjected(text, rule) {
  const found = findInjected(text)
  const revisions = found.get(rule.id)
  if (revisions === undefined) return false
  return revisions.has(rule.rev) || revisions.has('')
}

/** Trim to a budget, with an explicit suffix so a cut is never silent. */
export function truncateText(text, max) {
  const source = String(text ?? '')
  if (!Number.isFinite(max) || max <= 0) return ''
  if (source.length <= max) return source
  const room = Math.max(0, max - TRUNCATED_SUFFIX.length)
  return `${source.slice(0, room)}${TRUNCATED_SUFFIX}`
}

/** True when the message carries at least one text block. */
export function hasTextBlock(message) {
  return readTextBlocks(message).length > 0
}

function readTextBlocks(message) {
  if (!isObject(message) || !Array.isArray(message.content)) return []
  return message.content.filter((block) => isObject(block) && block.type === 'text' && typeof block.text === 'string')
}

/**
 * Pick the message to extend.
 *
 * The submission being entered is the last *user-sourced* message: other
 * plugins' step-tail messages carry their own `source.kind` (dsh-ops uses
 * `'dsh-ops:step-tail'`), so filtering on `source.kind === 'user'` keeps this
 * injector from decorating somebody else's synthetic message.
 */
export function chooseTarget(messages) {
  if (!Array.isArray(messages)) return null
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!isObject(message) || message.role !== 'user') continue
    const kind = isObject(message.source) ? message.source.kind : undefined
    if (kind === 'user' && hasTextBlock(message)) return { index, message }
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (isObject(message) && message.role === 'user') return { index, message }
  }
  return null
}

/**
 * Return a copy of the message with one extra text block at the end.
 *
 * Blocks are shallow-copied too, so neither the message array nor any block in
 * the caller's payload is touched even if the host froze only the top level.
 */
export function mergeIntoMessage(message, text) {
  const content = Array.isArray(message.content) ? message.content.map((block) => (isObject(block) ? { ...block } : block)) : []
  content.push({ type: 'text', text })
  return { ...message, content }
}

/**
 * Build the injection text for an ordered list of rules.
 *
 * `maxRulesPerSubmit` caps the count; `maxAppendedChars` caps the total, with
 * each rule's own `maxChars` applied first. Rules that do not fit are reported
 * in `skipped` rather than silently dropped.
 */
export function composeInjection(rules, options = {}) {
  const maxAppendedChars = Number.isFinite(options.maxAppendedChars) ? options.maxAppendedChars : 8000
  const maxRulesPerSubmit = Number.isFinite(options.maxRulesPerSubmit) ? options.maxRulesPerSubmit : 8
  const applied = []
  const skipped = []
  let text = ''
  let used = 0

  for (const rule of rules) {
    if (applied.length >= maxRulesPerSubmit) {
      skipped.push({ id: rule.id, reason: `超过单次上限 ${maxRulesPerSubmit} 条` })
      continue
    }
    const remaining = maxAppendedChars - used
    const separator = typeof rule.separator === 'string' ? rule.separator : '\n\n'
    const source = String(rule.text ?? '').trim()
    if (source === '') {
      skipped.push({ id: rule.id, reason: '规则正文为空' })
      continue
    }
    // Markers and separators are not optional, so reserve them before spending
    // the remaining budget on the body: under a tight budget the rule gets
    // shortened, not dropped wholesale.
    const overhead = `${separator}${blockFor(rule, '')}`.length
    const ownMax = rule.maxChars > 0 ? Math.min(rule.maxChars, remaining - overhead) : remaining - overhead
    if (ownMax <= 0) {
      skipped.push({ id: rule.id, reason: '总预算不足以容纳标记' })
      continue
    }
    const body = truncateText(source, ownMax)
    const block = `${separator}${blockFor(rule, body)}`
    if (block.length > remaining) {
      skipped.push({ id: rule.id, reason: '总预算不足以容纳该块' })
      continue
    }
    text += block
    used += block.length
    applied.push({ id: rule.id, origin: rule.origin, rev: rule.rev, chars: block.length, truncated: body.endsWith(TRUNCATED_SUFFIX) })
  }

  return { text, applied, skipped, chars: used }
}

/** Fold two rules with identical bodies, keeping the higher-priority one. */
export function dedupeByContent(rules) {
  const seen = new Map()
  const out = []
  for (const rule of rules) {
    const key = String(rule.text ?? '').replace(/\s+/g, ' ').trim()
    if (key === '') continue
    if (seen.has(key)) continue
    seen.set(key, rule.id)
    out.push(rule)
  }
  return out
}
