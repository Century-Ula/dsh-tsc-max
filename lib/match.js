/**
 * dsh-TSC-MAX — matching.
 *
 * Two independent gates decide whether a rule applies to one submission:
 *
 *   trigger — does the text the user just submitted mention what this rule is
 *             about? (`always` skips the question entirely)
 *   scope   — is this session inside the area the rule was meant for
 *             (workspace / agent preset / agent id)?
 *
 * Both are pure functions over plain data, so the whole decision is testable
 * without a running host.
 */

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Concatenate the text blocks of one message; non-text blocks are ignored. */
export function textOfMessage(message) {
  if (!isObject(message) || !Array.isArray(message.content)) return ''
  const parts = []
  for (const block of message.content) {
    if (isObject(block) && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/** The text the user just submitted, for trigger evaluation. */
export function candidateText(messages) {
  if (!Array.isArray(messages)) return ''
  return messages.map((message) => textOfMessage(message)).filter((text) => text !== '').join('\n')
}

/** Collapse whitespace so two visually equal instructions compare equal. */
export function normalizeSpace(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `C:\SSP\E\` and `c:/ssp/e` are the same directory on Windows. */
export function normalizePath(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
}

const REGEX_SPECIALS = /[.+^${}()|[\]\\]/g

function escapeRegex(text) {
  return text.replace(REGEX_SPECIALS, '\\$&')
}

/**
 * Translate a small glob (`*`, `**`, `?`) into an anchored regexp.
 *
 * `*` stops at a path separator, `**` crosses it — the behaviour people expect
 * from `C:/SSP/*` versus `C:/SSP/**`.
 */
export function globToRegExp(pattern) {
  const source = normalizePath(pattern)
  let out = '^'
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '*') {
      if (source[index + 1] === '*') {
        out += '.*'
        index += 1
      } else {
        out += '[^/]*'
      }
      continue
    }
    if (char === '?') {
      out += '[^/]'
      continue
    }
    out += escapeRegex(char)
  }
  out += '$'
  return new RegExp(out)
}

/**
 * Does a directory satisfy one scope entry?
 *
 * Exact match, prefix match (a parent directory covers its children), or glob.
 */
export function pathMatches(candidate, pattern) {
  const path = normalizePath(candidate)
  const wanted = normalizePath(pattern)
  if (path === '' || wanted === '') return false
  if (wanted.includes('*') || wanted.includes('?')) {
    if (globToRegExp(wanted).test(path)) return true
    // A glob that names a directory also covers everything below a match: a scope
    // written as `C:/SSP/*` means "any session under C:/SSP", not only the
    // immediate children, because a session that deep is still in that project.
    return globToRegExp(`${wanted}/**`).test(path)
  }
  return path === wanted || path.startsWith(`${wanted}/`)
}

/**
 * Does one scope block accept this context?
 *
 * An empty list means "no constraint on this dimension"; every populated list
 * must accept. `excludeWorkspaces` is checked first and always wins.
 */
export function scopeAccepts(scope, context = {}) {
  if (!isObject(scope)) return true
  const workspace = normalizePath(context.workspaceDir)
  const preset = String(context.preset ?? '').toLowerCase()
  const agentId = String(context.agentId ?? '').toLowerCase()

  const excludeWorkspaces = Array.isArray(scope.excludeWorkspaces) ? scope.excludeWorkspaces : []
  if (workspace !== '' && excludeWorkspaces.some((pattern) => pathMatches(workspace, pattern))) return false

  const workspaces = Array.isArray(scope.workspaces) ? scope.workspaces : []
  if (workspaces.length > 0) {
    if (workspace === '') return false
    if (!workspaces.some((pattern) => pathMatches(workspace, pattern))) return false
  }

  const presets = Array.isArray(scope.presets) ? scope.presets : []
  if (presets.length > 0) {
    if (preset === '') return false
    if (!presets.includes(preset)) return false
  }

  const agents = Array.isArray(scope.agents) ? scope.agents : []
  if (agents.length > 0) {
    if (agentId === '') return false
    const accepted = agents.some((pattern) => pattern === '*' || pattern === agentId || globToRegExp(pattern).test(agentId))
    if (!accepted) return false
  }

  return true
}

/**
 * Does the trigger block fire for this text?
 *
 * `mode: 'always'` ignores the term lists entirely. `exclude` is checked before
 * the mode, so a veto always wins. With no terms at all and a non-`always` mode
 * nothing can match — that is deliberate: a rule with no trigger and no scope is
 * almost always a half-written rule, not an instruction meant for every prompt.
 */
export function triggerAccepts(trigger, text) {
  if (!isObject(trigger)) return false
  const raw = String(text ?? '')
  const lower = raw.toLowerCase()

  const exclude = Array.isArray(trigger.exclude) ? trigger.exclude : []
  if (exclude.some((term) => term !== '' && lower.includes(String(term).toLowerCase()))) return false

  const mode = trigger.mode === 'always' ? 'always' : trigger.mode === 'all' ? 'all' : 'any'
  if (mode === 'always') return true

  const keywords = Array.isArray(trigger.keywords) ? trigger.keywords.filter((term) => term !== '') : []
  const regexps = Array.isArray(trigger.regexps) ? trigger.regexps.filter((regexp) => regexp instanceof RegExp) : []
  if (keywords.length === 0 && regexps.length === 0) return false

  const keywordHits = keywords.map((term) => lower.includes(String(term).toLowerCase()))
  const regexpHits = regexps.map((regexp) => {
    try {
      return regexp.test(raw)
    } catch {
      return false
    }
  })

  if (mode === 'all') return [...keywordHits, ...regexpHits].every(Boolean)
  return keywordHits.some(Boolean) || regexpHits.some(Boolean)
}

/** Both gates plus the per-rule switch. */
export function ruleMatches(rule, context = {}) {
  if (!isObject(rule) || rule.enabled === false) return false
  if (!triggerAccepts(rule.trigger, context.text ?? '')) return false
  return scopeAccepts(rule.scope, context)
}
