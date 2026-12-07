/**
 * Offline dry run for dsh-TSC-MAX.
 *
 * Builds a throw-away workspace, feeds the real `loadRules` / `planInjection`
 * pipeline with the messages a host would hand it, and prints what the model
 * would actually receive. No DSH host, no network, no side effects outside the
 * temp directory.
 *
 *   node scripts/simulate.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { normalizeConfig } from '../lib/config.js'
import { historyTextFromMessages, planInjection } from '../lib/plan.js'
import { clearRulesCache, loadRules } from '../lib/rules.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-max-sim-'))
const workspace = path.join(root, 'workspace')
fs.mkdirSync(workspace, { recursive: true })

const globalFile = path.join(root, 'rules.json')
fs.writeFileSync(
  globalFile,
  JSON.stringify(
    {
      version: 1,
      rules: [
        {
          id: 'json-out',
          priority: 100,
          text: '回答里若出现代码，必须是可直接运行的完整片段，并注明语言。',
          trigger: { mode: 'any', keywords: ['json', '接口'] },
        },
        {
          id: 'careful-scope',
          priority: 50,
          text: '这个工作区：改动前先说明会影响哪些文件。',
          trigger: { mode: 'always' },
          scope: { workspaces: ['C:/SSP/*'], excludeWorkspaces: ['C:/SSP/E/secret'] },
        },
        {
          id: 'once-only',
          text: '先给出结论，再给依据。',
          trigger: { mode: 'always' },
          dedupe: 'once',
        },
      ],
    },
    null,
    2,
  ),
)

fs.writeFileSync(
  path.join(workspace, '.dsh-tsc-max.json'),
  JSON.stringify({ rules: [{ id: 'careful-scope', text: '这个工作区：改动前先列出受影响文件，并给出回滚方式。', trigger: { mode: 'always' }, priority: 90, scope: { workspaces: ['C:/SSP/*'] } }] }, null, 2),
)

clearRulesCache()

const config = normalizeConfig({ rulesPath: globalFile, dedupe: 'once', createRulesFile: false })
const loaded = loadRules({ config, workspaceDir: workspace })

const userMessage = (text, id = 'msg-1') => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })

const show = (title, messages) => {
  console.log(`\n=== ${title}`)
  console.log(messages.at(-1)?.content?.at(-1)?.text ?? '<no appended block>')
}

console.log(`规则文件: ${loaded.files.map((file) => `${file.origin}=${file.path}(${file.count})`).join(', ')}`)
console.log(`加载规则: ${loaded.rules.map((rule) => `${rule.id}[${rule.origin}]`).join(', ')}`)
console.log(`规则问题: ${loaded.errors.length === 0 ? '无' : loaded.errors.join(' | ')}`)

const first = planInjection({
  messages: [userMessage('帮我把这个查询改成 JSON 接口')],
  rules: loaded.rules,
  config,
  turn: 1,
  workspaceDir: 'C:/SSP/E/dsh-TSC-MAX',
  agentId: 'sim-session',
})

console.log(`\n第一次提交: changed=${first.changed} applied=${(first.applied ?? []).map((item) => item.id).join(',') || '-'} chars=${first.chars ?? 0}`)
if (first.changed) {
  show('第一次提交后，模型看到的消息末尾', first.messages)
  console.log(`\n用户原文仍然完整保留在前面：${JSON.stringify(first.messages[0].content[0].text)}`)
}

const state = { injected: new Map((first.applied ?? []).map((item) => [item.id, { rev: item.rev, turn: 1 }])) }
const second = planInjection({
  messages: [userMessage('再改一版 JSON 接口', 'msg-2')],
  rules: loaded.rules,
  config,
  turn: 2,
  workspaceDir: 'C:/SSP/E/dsh-TSC-MAX',
  agentId: 'sim-session',
  historyText: historyTextFromMessages(first.messages ?? []),
  state,
})
console.log(`\n第二次提交: changed=${second.changed} applied=${(second.applied ?? []).map((item) => item.id).join(',') || '-'}`)
console.log(`跳过项: ${(second.skipped ?? []).map((item) => `${item.id}(${item.reason})`).join('; ') || '无'}`)

const noMatch = planInjection({
  messages: [userMessage('写一首关于秋天的诗')],
  rules: loaded.rules.filter((rule) => rule.id === 'json-out'),
  config: { ...config, dedupe: 'always' },
  turn: 1,
  workspaceDir: 'D:/elsewhere',
})
console.log(`\n不命中场景: changed=${noMatch.changed} reason=${noMatch.reason}`)

const outOfScope = planInjection({
  messages: [userMessage('hello')],
  rules: loaded.rules.filter((rule) => rule.id === 'careful-scope'),
  config: { ...config, dedupe: 'always' },
  turn: 1,
  workspaceDir: 'D:/elsewhere',
})
console.log(`作用范围外场景: changed=${outOfScope.changed} reason=${outOfScope.reason} skipped=${(outOfScope.skipped ?? []).map((item) => `${item.id}(${item.reason})`).join('; ') || '无'}`)

fs.rmSync(root, { recursive: true, force: true })
