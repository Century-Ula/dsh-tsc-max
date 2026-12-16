/**
 * The host-side optimizer: prompt construction, output cleaning, model choice and
 * every failure mode the whale button can hit.
 *
 * These are the rules the user is trusting when they press the whale:
 * 「只润色、不新增需求、不解释」— so they are asserted here rather than left to
 * a prompt nobody reads.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MODE_INSTRUCTIONS,
  OptimizeError,
  buildRequestMessages,
  buildSystemPrompt,
  buildUserPrompt,
  cleanOutput,
  collectStream,
  createOptimizer,
  extractMarked,
  extractStreamText,
  isOptimizeMode,
  isUnusableAnswer,
  looksLikeReasoning,
  needsStrictRetry,
  stripReasoningLines,
  resolveModel,
} from '../lib/optimize.js'

const baseConfig = (overrides = {}) => ({
  enabled: true,
  optimize: {
    mode: 'polish',
    maxChars: 200,
    temperature: 0.3,
    maxTokens: 500,
    timeoutMs: 5000,
    model: null,
    ...overrides,
  },
})

const selection = { provider: 'deepseek-account', model: 'deepseek-flash' }

/** A stream that yields the given chunks, one per iteration. */
const streamOf = async function* (chunks) {
  for (const chunk of chunks) yield chunk
}

const okLlm = (chunks) => ({ stream: async () => streamOf(chunks) })

test('every mode carries the "keep the meaning" constraints', () => {
  for (const mode of ['enhance', 'polish', 'tighten', 'structure']) {
    assert.equal(isOptimizeMode(mode), true)
    const prompt = buildSystemPrompt(mode)
    assert.ok(prompt.includes(MODE_INSTRUCTIONS[mode]), `模式 ${mode} 的指令要进提示`)
    assert.match(prompt, /不新增|不要新增/)
    assert.match(prompt, /不解释|不要解释/)
    assert.match(prompt, /使用原文的语言/)
    assert.match(prompt, /只输出优化后的提示词本身/)
  }
  assert.equal(isOptimizeMode('rewrite'), false)
  // 未知模式回落到 polish，而不是抛错（老配置/老客户端都可能送来旧值）
  assert.ok(buildSystemPrompt('rewrite').includes(MODE_INSTRUCTIONS.polish))
})

test('the draft is fenced so the model cannot mistake it for instructions', () => {
  const user = buildUserPrompt('把这句话改好')
  assert.match(user, /<<<草稿开始>>>/)
  assert.match(user, /<<<草稿结束>>>/)
  assert.ok(user.includes('把这句话改好'))

  const messages = buildRequestMessages({ text: '正文', mode: 'tighten' })
  assert.equal(Array.isArray(messages), true)
  assert.equal(messages.at(-1).role, 'user')
  const text = JSON.stringify(messages)
  assert.match(text, /正文/)
})

test('stream chunks and plain answers both collapse to text', async () => {
  assert.equal(extractStreamText('abc'), 'abc')
  assert.equal(extractStreamText({ type: 'text-delta', text: 'ab' }), 'ab')
  assert.equal(extractStreamText({ delta: 'cd' }), 'cd')
  assert.equal(extractStreamText({ type: 'finish' }), '')
  assert.equal(extractStreamText(null), '')

  assert.equal(await collectStream(streamOf([{ text: 'a' }, { delta: 'b' }])), 'ab')
  assert.equal(await collectStream({ text: '整段' }), '整段')
  assert.equal(await collectStream(null), '')

  assert.throws(
    () => extractStreamText({ type: 'error', message: '供应商拒绝了这次调用' }),
    (error) => error instanceof OptimizeError && error.code === 'GENERATION_FAILED',
  )
})

test('cleanOutput strips the wrappers models like to add', () => {
  assert.equal(cleanOutput('```\n写好的提示词\n```'), '写好的提示词')
  assert.equal(cleanOutput('优化后：写好的提示词'), '写好的提示词')
  assert.equal(cleanOutput('优化结果: 写好的提示词'), '写好的提示词')
  assert.equal(cleanOutput('"写好的提示词"'), '写好的提示词')
  assert.equal(cleanOutput('「写好的提示词」'), '写好的提示词')
  assert.equal(cleanOutput('第一段\n\n\n\n第二段'), '第一段\n\n第二段')
  assert.equal(cleanOutput('   '), '')
})

test('the settings override wins over the session default model', () => {
  assert.deepEqual(resolveModel(selection, null), { provider: 'deepseek-account', model: 'deepseek-flash', source: 'session' })
  assert.deepEqual(resolveModel(selection, { provider: 'p', model: 'm' }), { provider: 'p', model: 'm', source: 'override' })
  assert.deepEqual(resolveModel({ provider: { id: 'px' }, model: 'mx' }, null), { provider: 'px', model: 'mx', source: 'session' })
  assert.equal(resolveModel(null, null), null)
  assert.equal(resolveModel({ model: 'only-model' }, null), null)
  // 设置页把「自定义模型」存成空字符串占位；空值必须回落到会话默认模型。
  assert.deepEqual(resolveModel(selection, { provider: '', model: '' }), { provider: 'deepseek-account', model: 'deepseek-flash', source: 'session' })
})

test('a happy path returns text, model and the before/after sizes', async () => {
  const optimizer = createOptimizer({
    getLlm: () => okLlm([{ text: '优化后：' }, { text: '更清楚的一句话' }]),
    getSelection: () => selection,
    currentConfig: () => baseConfig(),
    now: (() => { let t = 0; return () => (t += 12) })(),
  })
  assert.equal(optimizer.available(), true)
  const result = await optimizer.optimize({ text: '更清楚的一句', mode: 'polish' })
  assert.equal(result.text, '更清楚的一句话')
  assert.equal(result.mode, 'polish')
  assert.deepEqual(result.model, { provider: 'deepseek-account', model: 'deepseek-flash', source: 'session' })
  assert.equal(result.chars.before, '更清楚的一句'.length)
  assert.equal(result.chars.after, '更清楚的一句话'.length)
})

test('an unknown mode falls back to the configured one', async () => {
  let seen = null
  const optimizer = createOptimizer({
    getLlm: () => ({ stream: async (options) => { seen = options; return streamOf([{ text: '结果' }]) } }),
    getSelection: () => selection,
    currentConfig: () => baseConfig({ mode: 'tighten' }),
  })
  const result = await optimizer.optimize({ text: '原文', mode: 'whatever' })
  assert.equal(result.mode, 'tighten')
  assert.match(seen.system, /压缩/)
})

test('failure modes come back as actionable OptimizeErrors', async () => {
  const call = (options = {}) => createOptimizer({
    getLlm: options.getLlm ?? (() => okLlm([{ text: 'x' }])),
    getSelection: options.getSelection ?? (() => selection),
    currentConfig: options.currentConfig ?? (() => baseConfig()),
  })

  await assert.rejects(() => call({ currentConfig: () => ({ ...baseConfig(), enabled: false }) }).optimize({ text: '有些字' }), (error) => error.code === 'DISABLED' && error.status === 409)
  await assert.rejects(() => call().optimize({ text: '   ' }), (error) => error.code === 'EMPTY_TEXT' && error.status === 400)
  await assert.rejects(() => call().optimize({ text: 'x'.repeat(201) }), (error) => error.code === 'TOO_LONG' && error.status === 413)
  await assert.rejects(() => call({ getLlm: () => null }).optimize({ text: '有些字' }), (error) => error.code === 'NO_LLM_SERVICE')
  await assert.rejects(() => call({ getSelection: () => null }).optimize({ text: '有些字' }), (error) => error.code === 'NO_MODEL')
  await assert.rejects(
    () => call({ getLlm: () => okLlm([{ text: '   ' }]) }).optimize({ text: '有些字' }),
    (error) => error.code === 'EMPTY_RESULT' && error.status === 502,
  )
  await assert.rejects(
    () => call({ getLlm: () => ({ stream: async () => { throw new Error('上游 500') } }) }).optimize({ text: '有些字' }),
    (error) => error.code === 'GENERATION_FAILED' && error.message === '上游 500',
  )
})

test('a slow model is cut off by the timeout instead of hanging the button', async () => {
  const optimizer = createOptimizer({
    // 永不产出内容，只在 signal 触发时拒绝——模拟一个卡死的上游。
    getLlm: () => ({
      stream: async (options) => ({
        async *[Symbol.asyncIterator]() {
          await new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          })
        },
      }),
    }),
    getSelection: () => selection,
    currentConfig: () => baseConfig({ timeoutMs: 25 }),
  })
  await assert.rejects(
    () => optimizer.optimize({ text: '有些字' }),
    (error) => error.code === 'TIMEOUT' && error.status === 504,
  )
})

test('the caller can cancel an optimization', async () => {
  const optimizer = createOptimizer({
    getLlm: () => ({
      stream: async (options) => ({
        async *[Symbol.asyncIterator]() {
          await new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          })
        },
      }),
    }),
    getSelection: () => selection,
    currentConfig: () => baseConfig({ timeoutMs: 5000 }),
  })
  const controller = new AbortController()
  const pending = optimizer.optimize({ text: '有些字', signal: controller.signal })
  // 让 stream() 先挂上 abort 监听，再取消：真实链路里取消总是发生在建流之后。
  await new Promise((resolve) => setTimeout(resolve, 10))
  controller.abort()
  await assert.rejects(() => pending, (error) => error.code === 'ABORTED' && error.status === 499)
})

test('the answer is read between the markers, not around them', () => {
  const leaking =
    'The user wants me to polish a draft. I should keep the meaning.\n\n' +
    '<<<PROMPT>>>帮我把这段话写得更清楚一些，然后发给团队。<<<END>>>'
  assert.equal(extractMarked(leaking), '帮我把这段话写得更清楚一些，然后发给团队。')
  assert.equal(extractMarked('没有标记的回答'), null)
  assert.equal(cleanOutput(leaking), '帮我把这段话写得更清楚一些，然后发给团队。')

  // 标记在、内容干净：整段推理都不会进到输入框
  const clean = '<<<PROMPT>>>只保留这一句。<<<END>>>'
  assert.equal(cleanOutput(clean), '只保留这一句。')
})

test('markerless answers lose their analysis lines instead of the whole answer', () => {
  const leaked = 'The user wants a polish.\nI should keep it short.\n帮我把这句话写清楚。'
  assert.equal(looksLikeReasoning(leaked), true)
  assert.equal(stripReasoningLines(leaked), '帮我把这句话写清楚。')
  assert.equal(looksLikeReasoning('帮我把这句话写清楚。'), false)

  // 没有标记 + 明显膨胀 = 可疑；有标记的合法扩写不算
  assert.equal(needsStrictRetry('x'.repeat(2000), '一句话'), true)
  assert.equal(needsStrictRetry(`<<<PROMPT>>>${'x'.repeat(2000)}<<<END>>>`, '一句话'), false)
})

test('a leaking first attempt is retried once with the strict prompt', async () => {
  const systems = []
  const chunks = [
    ['The user wants a polish.', '\nI should keep the meaning.'],
    ['<<<PROMPT>>>帮我把这句话写清楚。<<<END>>>'],
  ]
  let call = 0
  const llm = {
    stream: async (options) => {
      systems.push(options.system)
      const payload = chunks[Math.min(call, chunks.length - 1)]
      call += 1
      return streamOf(payload)
    },
  }
  const optimizer = createOptimizer({ getLlm: () => llm, getSelection: () => selection, currentConfig: baseConfig })
  const result = await optimizer.optimize({ text: '帮我把这句话写清楚' })
  assert.equal(result.text, '帮我把这句话写清楚。')
  assert.equal(call, 2)
  assert.match(systems[1], /上一轮你把思考过程写进了答案/)
  assert.equal(systems[0].includes('上一轮你把思考过程写进了答案'), false)
})

test('narration outside the markers is ignored when the marked answer is usable', async () => {
  const raw =
    'The user wants me to polish a draft.\nI should keep the meaning.\n\n' +
    '<<<PROMPT>>>请在不新增需求的前提下，把验收标准写得更清楚。<<<END>>>'
  let call = 0
  const llm = {
    stream: async () => {
      call += 1
      return streamOf([{ text: raw }])
    },
  }
  const optimizer = createOptimizer({ getLlm: () => llm, getSelection: () => selection, currentConfig: baseConfig })
  const result = await optimizer.optimize({ text: '帮我把验收标准写清楚' })
  assert.equal(result.text, '请在不新增需求的前提下，把验收标准写得更清楚。')
  assert.equal(call, 1)
  assert.equal(needsStrictRetry(raw, '帮我把验收标准写清楚'), false)
  assert.equal(cleanOutput(raw), result.text)
})

test('narration inside the markers is still rejected and reported as a leak', async () => {
  let call = 0
  const llm = {
    stream: async () => {
      call += 1
      return streamOf([
        {
          text:
            '<<<PROMPT>>>The user wants a polish.\nI should keep the meaning.<<<END>>>',
        },
      ])
    },
  }
  const optimizer = createOptimizer({ getLlm: () => llm, getSelection: () => selection, currentConfig: baseConfig })
  await assert.rejects(
    () => optimizer.optimize({ text: '帮我把这句话写清楚' }),
    (error) => error.code === 'REASONING_LEAK' && error.status === 502,
  )
  assert.equal(call, 2)
})

test('an empty marked body is unusable and is not written back', async () => {
  let call = 0
  const llm = {
    stream: async () => {
      call += 1
      return streamOf(['<<<PROMPT>>><<<END>>>'])
    },
  }
  const optimizer = createOptimizer({ getLlm: () => llm, getSelection: () => selection, currentConfig: baseConfig })
  await assert.rejects(
    () => optimizer.optimize({ text: '帮我把这句话写清楚' }),
    (error) => error.code === 'EMPTY_RESULT' && error.status === 502,
  )
  assert.equal(call, 2)
})

test('attempt diagnostics carry timing and flags but not draft or model text', async () => {
  const draft = '需要保密的草稿内容'
  const answer = '需要保密的模型正文'
  const logs = []
  const llm = {
    stream: async () => streamOf([`<<<PROMPT>>>${answer}<<<END>>>`]),
  }
  const optimizer = createOptimizer({
    getLlm: () => llm,
    getSelection: () => selection,
    currentConfig: baseConfig,
    log: (level, message) => logs.push({ level, message }),
    now: (() => {
      let t = 100
      return () => (t += 25)
    })(),
  })
  await optimizer.optimize({ text: draft })
  const line = logs.find((entry) => entry.message.includes('attempt=1'))
  assert.ok(line)
  assert.equal(line.level, 'info')
  assert.match(line.message, /strict=false/)
  assert.match(line.message, /durationMs=\d+/)
  assert.match(line.message, /marked=true/)
  assert.match(line.message, /issue=ok/)
  const joined = logs.map((entry) => entry.message).join('\n')
  assert.equal(joined.includes(draft), false)
  assert.equal(joined.includes(answer), false)
})

test('a model that keeps narrating is reported instead of written back', async () => {
  const llm = { stream: async () => streamOf(['The user wants a polish.\nI should keep the meaning.']) }
  const optimizer = createOptimizer({ getLlm: () => llm, getSelection: () => selection, currentConfig: baseConfig })
  await assert.rejects(
    () => optimizer.optimize({ text: '帮我把这句话写清楚' }),
    (error) => error instanceof OptimizeError && error.code === 'REASONING_LEAK' && error.status === 502,
  )
})

test('the prompt carries the "增强优化" spec the user asked for', () => {
  const prompt = buildSystemPrompt('polish')

  // 用户原话里的五件事，逐条落到提示里
  assert.match(prompt, /增强优化/)
  assert.match(prompt, /完整保留原意、主题、约束和目标输出类型/)
  assert.match(prompt, /补充必要上下文/)
  assert.match(prompt, /明确任务范围/)
  assert.match(prompt, /期望输出格式/)
  assert.match(prompt, /消除歧义、冗余与不明确表述/)

  // 关键边界：补上下文 ≠ 新增需求（否则"增强"会变成扩写需求）
  assert.match(prompt, /补充上下文不等于新增需求/)
  assert.match(prompt, /不得添加用户没有提出的功能/)

  // strict 轮次仍然只讲"别写分析"，不重复整份规范
  const strict = buildSystemPrompt('polish', { strict: true })
  assert.ok(strict.length > prompt.length)
  assert.match(strict, /Markdown|代码块|输出形态/)
})

test('the enhance mode prescribes the five-section spec the user benchmarked', () => {
  const prompt = buildSystemPrompt('enhance')

  // 首句是动作指令，正文五段，标题加粗 + 全角冒号
  assert.match(prompt, /一句祈使句/)
  assert.match(prompt, /对象 \+ 动作 \+ 目标状态/)
  assert.match(prompt, /至少一条给出可核对的量化阈值/)
  for (const heading of ['**背景**', '**调整范围**', '**具体要求**', '**输出格式**', '**验收标准**']) {
    assert.ok(prompt.includes(heading), `增强模式必须给出 ${heading}`)
  }

  // 本模式允许把程度词换成阈值，但不许新增功能
  assert.match(prompt, /把模糊程度词换成可核对区间或阈值/)
  assert.match(prompt, /禁止：新增用户没有提出的功能/)
  // 寒暄不要硬套五段
  assert.match(prompt, /寒暄、情绪或提问时不要硬套五段/)

  // 润色模式不套五段（长短句混在一起会给小模型瞎扩写的机会）
  assert.equal(buildSystemPrompt('polish').includes('**验收标准**'), false)

  // 增强模式的合法扩写不能被当成跑飞：同样的长答案在 polish 下可疑，在 enhance 下可信
  const long = '背景'.repeat(300)
  assert.equal(needsStrictRetry(long, '感觉图标有点小呀。', 'polish'), true)
  assert.equal(needsStrictRetry(long, '感觉图标有点小呀。', 'enhance'), false)
})

test('a marker-less fragment in another language is unusable, a real edit is not', () => {
  // 线上事故（v3.3.0）：中文草稿换来一个英文单词 "and"
  assert.equal(isUnusableAnswer('and', '感觉图标有点小呀。'), true)
  assert.equal(isUnusableAnswer('', '随便写点什么'), true)
  assert.equal(isUnusableAnswer(' ', '随便写点什么'), true)

  // 正常结果不能误判：同语言、够长
  assert.equal(isUnusableAnswer('感觉这个图标稍微小了一点，能放大些吗？', '感觉图标有点小呀。'), false)
  // 原文本身是英文时，英文答案是对的
  assert.equal(isUnusableAnswer('Could the icon be a bit larger?', 'icon looks small'), false)
})

test('the single-word answer is retried with the strict prompt, then reported as empty', async () => {
  const systems = []
  let call = 0
  const llm = {
    stream: async (options) => {
      systems.push(options.system)
      call += 1
      return streamOf([{ type: 'text-delta', text: 'and' }])
    },
  }
  const optimizer = createOptimizer({ getLlm: () => llm, getSelection: () => selection, currentConfig: baseConfig })
  await assert.rejects(
    () => optimizer.optimize({ text: '感觉图标有点小呀。' }),
    (error) => error instanceof OptimizeError && error.code === 'EMPTY_RESULT' && error.status === 502,
  )
  assert.equal(call, 2)
  assert.equal(systems[0].includes('上一轮你把思考过程写进了答案'), false)
  assert.match(systems[1], /上一轮你把思考过程写进了答案/)
})
