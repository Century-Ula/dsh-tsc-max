/**
 * dsh-TSC-MAX — the whale's brain: one draft in, one better draft out.
 *
 * Everything here is injectable so the module stays testable without a host:
 *   - `getLlm()`        → the host `llm` service (needs `.stream()`)
 *   - `getSelection()`  → `agentDefaultModel.currentSelection()`, i.e.
 *                         `{ provider, model, reasoningEffort? }`
 *   - `currentConfig()` → the normalized config (mode, limits, timeout)
 *
 * The prompt contract is deliberately narrow. The one thing this feature must
 * never do is change what the user asked for: the model is told to keep every
 * goal, constraint, boundary, identifier, path and number, to not invent
 * requirements, and to answer with the prompt alone — no preamble, no fences.
 * Temperature defaults low so the same draft lands on the same wording.
 */

/** How the draft is rewritten. Keep the ids stable: they are stored in config. */
export const MODE_INSTRUCTIONS = Object.freeze({
  polish: '在保持原意与信息量不变的前提下润色：修掉病句、指代不清、术语不一致，补上缺失的连接词，让句子更顺、更准确。不要新增需求，不要删掉任何约束。',
  tighten: '在不丢失任何关键信息（目标、约束、边界、专有名词、数字、路径）的前提下压缩：删掉重复、废话、客套和自相矛盾的表述，让每条信息只出现一次。',
  structure: '在不发明新需求的前提下重排结构：显式写出目标、约束与边界、交付物与验收点，把混在一起的诉求拆成条目；原文已有的清晰结构不要为了“更专业”而重排。',
  enhance: '把模糊反馈升级成可执行规格（背景 → 范围 → 具体要求 → 输出格式 → 验收标准）：允许把程度词换成可核对阈值、补齐验收口径，不许新增功能或替用户做产品决定。',
})

export class OptimizeError extends Error {
  constructor(code, message, status = 502) {
    super(message)
    this.name = 'OptimizeError'
    this.code = code
    this.status = status
  }
}

export function isOptimizeMode(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MODE_INSTRUCTIONS, value)
}

/**
 * The system half of the request: "增强优化" in the user's own wording.
 *
 * The spec the user asked for (2026-12-07) and the old safeguards pull in
 * opposite directions — "补充必要上下文" invites the model to invent scope, while
 * "不新增需求" forbids exactly that. The compromise is spelled out as its own
 * block rather than left to the model to reconcile: context may only be added
 * where the draft is ambiguous, and never as a new requirement.
 */
const ENHANCE_BODY = [
  '增强优化的目标（本模式的默认交付形态）：',
  '1. 完整保留原意、主题、约束和目标输出类型：改写后仍是同一件事、同一个交付物。',
  '2. 把“感受”翻译成“动作 + 可核对的目标状态”：第一句就是可执行指令，动词开头，点名对象。',
  '3. 补齐可执行所需的上下文、量化阈值与验收口径——这属于执行细节，不是新增需求。',
  '4. 收紧范围：正面清单写“改什么”，负面清单写“不改什么”，改动半径保持在最小必要。',
  '5. 消除歧义、冗余与自相矛盾处。',
  '',
  '输出结构（首句之后按此顺序，标题加粗 + 全角冒号；推不出的段落直接省略，不要空转）：',
  '首句：一句祈使句，把「对象 + 动作 + 目标状态」说完，不追加条件句。',
  '**背景**：现状、载体与环境（在哪用、给谁、什么形态、当前什么问题）。',
  '**调整范围**：改什么 / 不改什么。',
  '**具体要求**：编号列表，每条一个可核对的要求；至少一条给出可核对的量化阈值（比例区间、像素区间、最小热区、分辨率与缩放），拿不准就给区间并注明「可按实际微调」，不要把拍板推回给用户。',
  '**输出格式**：编号列表，写清交付形态与附带说明（改动清单、验证方式）。',
  '**验收标准**：一句可判定的完成条件，列 2–4 个可观察结果。',
  '',
  '允许与禁止（第 2、3 条就是本模式的边界）：',
  '- 允许：把模糊程度词换成可核对区间或阈值；点名原文已隐含的对象；补上验收口径与交付形态。',
  '- 要求：至少一处量化（比例/像素/热区/分辨率之一），否则本条反馈仍不可执行。',
  '- 允许：原文只有一句但已是明确诉求时，扩写成上面的规格——这正是本模式要达到的效果，不算越界。',
  '- 禁止：新增用户没有提出的功能、能力或产品决定；替换原文已有的技术选型、数值与边界。',
  '- 禁止：臆造业务事实（文件名、接口名、账号、具体文案）；拿不准就写通用约束。',
  '- 原文只是寒暄、情绪或提问时不要硬套五段，轻微润色即可。',
]

const SHARED_BODY = [
  '',
  '增强优化的目标（逐条落实，但不得越界）：',
  '1. 完整保留原意、主题、约束和目标输出类型，这是底线，改写不能让它们变味。',
  '2. 补充必要上下文：只补消歧义必需的信息（用在哪、交给谁、按什么形态交付）。',
  '3. 明确任务范围：写清做什么、不做什么，边界与原文一致，不许扩大。',
  '4. 明确执行要求与期望输出格式：把散落的要求归拢成可执行指令，输出形态以原文为准。',
  '5. 消除歧义、冗余与不明确表述：删重复、删空话、调和自相矛盾处。',
  '',
  '边界（第 2 条只在这个范围内成立）：',
  '- 补充上下文不等于新增需求：不得添加用户没有提出的功能、技术选型、验收标准、流程或产品决定。',
  '- 原文只是一句话、一个问题或一声闲聊时，轻微润色即可，不要扩写成需求文档。',
]

export function buildSystemPrompt(mode, { strict = false } = {}) {
  const resolved = isOptimizeMode(mode) ? mode : 'polish'
  const lines = [
    '你是「提示词优化器」。只输出优化后的提示词本身，包在 <<<PROMPT>>> 与 <<<END>>> 之间；标记之外一个字都不要写。',
    `本次模式：${resolved}。${MODE_INSTRUCTIONS[resolved]}`,
    ...(resolved === 'enhance' ? ENHANCE_BODY : SHARED_BODY),
    '',
    '硬约束：',
    '1. 保留全部目标、约束、边界、专有名词、代码、命令、路径、数字；可调措辞，不可改含义。',
    '2. 不新增用户没提出的需求，不替用户做产品、技术或流程决定。',
    '3. 不解释、不寒暄、不写“优化后如下”，只输出提示词本身。',
    '4. 中英混写、代码块、URL、占位符一律保持原样。',
    '5. “不要/禁用/必须/仅限”这类否定或强约束务必原样保留。',
    '6. 目标输出类型不变：要 JSON 还是 JSON，要表格还是表格，要代码还是代码。',
    '7. 不写任何思考过程；需要判断时也不要把判断写出来。',
    '',
    '语言与格式：',
    '- 使用原文的语言作答（原文是中文就写中文），不要写任何英文说明。',
    '- 标记之间只放提示词本身：不要前言、不要 Markdown 代码块、不要引号。',
    '- 原文本来就没有可改之处时，把原文原样放回标记之间。',
  ]
  if (strict) {
    lines.push(
      '',
      '上一轮你把思考过程写进了答案。这一轮只给 <<<PROMPT>>> 与 <<<END>>> 之间的提示词，',
      '用原文的语言，不写 "The user / I should / Note / Output" 之类的话，不复述任务。',
    )
  }
  return lines.join('\n')
}

/** The user half of the request: the draft, quoted between markers. */
export function buildUserPrompt(draft) {
  return ['请优化下面这段提示词草稿：', '<<<草稿开始>>>', String(draft ?? ''), '<<<草稿结束>>>'].join('\n')
}

/** A complete `GenerateOptions.messages` array. */
export function buildRequestMessages({ text, mode }) {
  return [{ role: 'user', content: [{ type: 'text', text: buildUserPrompt(text) }], source: { kind: 'dsh-tsc-max', purpose: 'optimize', mode } }]
}

/**
 * Pull text out of one stream chunk.
 *
 * The chunk union is versioned by the host; being liberal here is cheaper than
 * being wrong on the next upgrade. Unknown chunk types contribute nothing, and
 * an `error` chunk becomes a thrown error so the caller reports a real message
 * instead of an empty result.
 */
export function extractStreamText(chunk) {
  if (chunk === null || chunk === undefined) return ''
  if (typeof chunk === 'string') return chunk
  if (typeof chunk !== 'object') return ''
  if (chunk.type === 'error') {
    const message = typeof chunk.message === 'string' && chunk.message !== '' ? chunk.message : 'model stream failed'
    throw new OptimizeError('GENERATION_FAILED', message, 502)
  }
  if (typeof chunk.text === 'string') return chunk.text
  if (typeof chunk.delta === 'string') return chunk.delta
  return ''
}

/** Drain an async iterable (or a plain iterable) of chunks into one string. */
export async function collectStream(stream) {
  let text = ''
  if (stream === null || stream === undefined) return text
  if (typeof stream[Symbol.asyncIterator] !== 'function' && typeof stream[Symbol.iterator] !== 'function') {
    // Some host versions resolve `{ text }` or `{ content }` directly.
    if (typeof stream.text === 'string') return stream.text
    if (typeof stream.content === 'string') return stream.content
    return text
  }
  for await (const chunk of stream) text += extractStreamText(chunk)
  return text
}

const MARKED = /<<<PROMPT>>>([\s\S]*?)<<<END>>>/

/**
 * Text between the answer markers, or null when the model ignored them.
 *
 * The first live call returned its whole chain of thought as the answer; the
 * markers are what make "this is the prompt, that is the thinking" decidable
 * instead of a guess.
 */
export function extractMarked(raw) {
  const match = MARKED.exec(String(raw ?? ''))
  return match === null ? null : match[1]
}

/**
 * Lines that are the model talking to itself rather than a prompt.
 *
 * Used to judge the candidate answer body: marked answers are checked inside
 * the markers, marker-less answers as a whole. Deleting an obvious analysis
 * line is safer than writing it into the composer.
 */
const META_LINE = /^(?:the user|the draft|i should|i will|i'll|i need|let me|note\s*[:：]|output\s*[:：]|just output|keep the meaning|that's it|so the answer|final answer|therefore)/i

/** The part of the response the answer guard is allowed to judge. */
function answerShape(raw) {
  const value = String(raw ?? '')
  const marked = extractMarked(value)
  return { value, marked, body: marked === null ? value : marked }
}

function answerLimit(draft, mode) {
  /* 增强模式本来就要把一句话扩成规格，长度阈值必须放宽，否则合法扩写会被当成跑飞。 */
  return mode === 'enhance' ? Math.max(4000, String(draft ?? '').length * 30) : Math.max(400, String(draft ?? '').length * 5)
}

export function stripReasoningLines(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => !META_LINE.test(line.trim()))
    .join('\n')
    .trim()
}

/** Several analysis-looking lines: the model is talking to itself. */
export function looksLikeReasoning(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => META_LINE.test(line.trim())).length >= 2
}

/**
 * Should this answer be thrown away and asked for again with harsher rules?
 *
 * Either the model narrated its reasoning, or it ignored the answer markers and
 * returned something many times longer than a short draft (a one-line prompt
 * that "optimizes" into 29× the text is not a polish). Marker-wrapped answers
 * are trusted, so a legitimately expanded structure prompt is not retried.
 */
export function needsStrictRetry(raw, draft = '', mode = '') {
  const { value, marked, body } = answerShape(raw)
  /* 有标记时，标记外是模型的草稿纸，不是待验收的答案；只判断标记内。
     没有标记时才退回全段判断。 */
  if (looksLikeReasoning(body)) return true
  return marked === null && value.length > answerLimit(draft, mode)
}

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

/**
 * An answer that cannot be written back at all.
 *
 * Live failure (v3.3.0): the model answered a Chinese draft with the single word
 * "and" — marker-less, one token, zero CJK. It was short enough to slip past
 * `needsStrictRetry` (which only looks for narration or runaway length) and the
 * composer would have replaced the user's sentence with it. Length and language
 * are the two cheap tells that catch that class of answer.
 */
export function isUnusableAnswer(cleaned, draft = '') {
  const value = String(cleaned ?? '').trim()
  if (value.length < 2) return true
  /* 原文是中文、答案却一个汉字都没有 → 模型在说英文，不是优化结果。 */
  if (CJK.test(String(draft ?? '')) && !CJK.test(value)) return true
  return false
}

/**
 * Why one raw response is not usable as the answer, or null if it is usable.
 * Shared by the retry guard and the diagnostics so the logged reason is the
 * same reason that decides the branch.
 */
function answerIssue(raw, draft = '', mode = '') {
  const { value, marked, body } = answerShape(raw)
  if (looksLikeReasoning(body)) return 'reasoning'
  if (marked === null && value.length > answerLimit(draft, mode)) return 'unmarked-long'
  if (isUnusableAnswer(cleanOutput(value), draft)) return 'unusable'
  return null
}

const LABEL_PREFIX = /^(?:优化后(?:的)?(?:提示词|结果)?|优化结果|改写后(?:的)?(?:提示词|结果)?|优化版本|optimized(?:\s+prompt)?|here\s+is(?:\s+the)?(?:\s+optimized)?(?:\s+prompt)?)\s*[:：]\s*/i
const FENCE = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```$/

/**
 * Normalize the model's answer into something the composer can accept as-is.
 *
 * Models like to add `优化后：` / wrap the answer in fences / return it quoted.
 * All three would end up in the user's draft, so they are removed here rather
 * than left to the user to clean up.
 */
export function cleanOutput(raw) {
  const source = String(raw ?? '')
  const marked = extractMarked(source)
  let text = (marked === null ? source : marked).replace(/\r\n/g, '\n').trim()
  if (text === '') return ''
  const fenced = FENCE.exec(text)
  if (fenced) text = fenced[1].trim()
  text = text.replace(LABEL_PREFIX, '').trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === '“' && last === '”') || (first === '「' && last === '」')) {
      text = text.slice(1, -1).trim()
    }
  }
  /* 没有标记 = 模型没按格式来，把明显的自述行删掉，剩下的交给长度守卫判断。 */
  if (marked === null) text = stripReasoningLines(text)
  return text.replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Pick the provider/model for one optimization.
 *
 * `override` (from the settings page) wins; otherwise the session default is
 * used, which is what the user sees in the model picker and therefore the least
 * surprising choice.
 */
export function resolveModel(selection, override) {
  if (override && typeof override.provider === 'string' && typeof override.model === 'string' && override.provider !== '' && override.model !== '') {
    return { provider: override.provider, model: override.model, source: 'override' }
  }
  if (!selection || typeof selection !== 'object') return null
  const provider = typeof selection.provider === 'string' ? selection.provider : selection.provider?.id
  const model = typeof selection.model === 'string' ? selection.model : null
  if (typeof provider !== 'string' || typeof model !== 'string' || provider === '' || model === '') return null
  return { provider, model, source: 'session' }
}

const safeCall = (fn, fallback) => {
  try {
    const value = fn()
    return value === undefined || value === null ? fallback : value
  } catch {
    return fallback
  }
}

/**
 * Build the optimizer the host route calls.
 *
 * Failure modes are all `OptimizeError` with an HTTP-ish status, because the
 * client shows `error.message` verbatim next to the button: a code the user can
 * act on beats a stack trace in the console.
 */
export function createOptimizer({ getLlm, getSelection, currentConfig, log = () => {}, now = () => Date.now() }) {
  return {
    /** Whether `/api/optimize` can work at all right now. */
    available() {
      const llm = safeCall(getLlm, null)
      return Boolean(llm && typeof llm.stream === 'function')
    },

    async optimize({ text, mode, signal, sessionId } = {}) {
      const cfg = currentConfig()
      if (!cfg.enabled) throw new OptimizeError('DISABLED', 'dsh-TSC-MAX 已在设置里关闭', 409)

      const draft = typeof text === 'string' ? text : ''
      if (draft.trim() === '') throw new OptimizeError('EMPTY_TEXT', '输入框是空的，没有可优化的内容', 400)
      if (draft.length > cfg.optimize.maxChars) {
        throw new OptimizeError(
          'TOO_LONG',
          `草稿 ${draft.length} 字，超过上限 ${cfg.optimize.maxChars} 字；可先在设置里调大「优化输入上限」`,
          413,
        )
      }

      const llm = safeCall(getLlm, null)
      if (!llm || typeof llm.stream !== 'function') {
        throw new OptimizeError('NO_LLM_SERVICE', '宿主没有可用的 llm 服务，暂时无法优化', 503)
      }

      const selection = safeCall(getSelection, null)
      const target = resolveModel(selection, cfg.optimize.model)
      if (!target) {
        throw new OptimizeError('NO_MODEL', '无法确定用哪个模型：会话没有默认模型，且设置里未指定优化模型', 409)
      }

      const resolvedMode = isOptimizeMode(mode) ? mode : cfg.optimize.mode
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('optimize timeout')), cfg.optimize.timeoutMs)
      const onAbort = () => controller.abort(signal?.reason)
      if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true })
      const startedAt = now()

      try {
        const attempt = async (strict) => {
          const attemptStartedAt = now()
          const stream = await llm.stream({
            provider: target.provider,
            model: target.model,
            messages: buildRequestMessages({ text: draft, mode: resolvedMode }),
            system: buildSystemPrompt(resolvedMode, { strict }),
            temperature: strict ? 0 : cfg.optimize.temperature,
            maxTokens: cfg.optimize.maxTokens,
            signal: controller.signal,
            sessionId,
            purpose: 'dsh-tsc-max:optimize',
          })
          const raw = await collectStream(stream)
          const { marked, value } = answerShape(raw)
          const issue = answerIssue(raw, draft, resolvedMode)
          /* 只记录长度、标志、原因与耗时，不记录草稿或模型原文。 */
          log(
            'info',
            `optimize: attempt=${strict ? 2 : 1} strict=${strict} durationMs=${Math.max(0, now() - attemptStartedAt)} marked=${marked !== null} rawChars=${value.length} issue=${issue ?? 'ok'}`,
          )
          return raw
        }

        const issueOf = (value) => answerIssue(value, draft, resolvedMode)
        const describe = (value, issue) => {
          const { marked, value: text } = answerShape(value)
          return `原因=${issue} 标记=${marked ? '有' : '无'} 原文=${text.length} 字`
        }

        let raw = await attempt(false)
        let issue = issueOf(raw)
        if (issue !== null) {
          log('warn', `optimize: 第 1 次回答未通过（${describe(raw, issue)}），用更严格的约束重试一次`)
          raw = await attempt(true)
          issue = issueOf(raw)
          if (issue !== null) {
            const leak = looksLikeReasoning(answerShape(raw).body)
            throw new OptimizeError(
              leak ? 'REASONING_LEAK' : 'EMPTY_RESULT',
              leak
                ? '模型把思考过程当成了答案，本次结果已丢弃；请重试，或改用其他模式'
                : '模型没有返回可用的内容，请重试',
              502,
            )
          }
        }
        const optimized = cleanOutput(raw)
        if (optimized === '') throw new OptimizeError('EMPTY_RESULT', '模型没有返回可用的内容，请重试', 502)
        if (optimized === draft.trim()) {
          log('info', 'optimize: 模型返回与原文一致，按未改动处理')
        }
        return {
          text: optimized,
          mode: resolvedMode,
          model: { provider: target.provider, model: target.model, source: target.source },
          chars: { before: draft.length, after: optimized.length },
          elapsedMs: Math.max(0, now() - startedAt),
        }
      } catch (error) {
        if (error instanceof OptimizeError) throw error
        if (controller.signal.aborted) {
          const timedOut = error?.message === 'optimize timeout' || controller.signal.reason?.message === 'optimize timeout'
          throw new OptimizeError(timedOut ? 'TIMEOUT' : 'ABORTED', timedOut ? `优化超时（${cfg.optimize.timeoutMs}ms）` : '优化已取消', timedOut ? 504 : 499)
        }
        const message = typeof error?.message === 'string' && error.message !== '' ? error.message : '模型调用失败'
        throw new OptimizeError('GENERATION_FAILED', message, 502)
      } finally {
        clearTimeout(timer)
        if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort)
      }
    },
  }
}
