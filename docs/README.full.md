# dsh-TSC-MAX

> DeepSeek Harness（DSH）插件：按规则把补充提示词追加进你提交的消息，再配一颗输入框里的「一键优化」鲸鱼。

当前版本 **3.6.0**，许可证 MIT（见 `package.json`）。

## 项目简介

dsh-TSC-MAX 是给 DeepSeek Harness 用的提示词增强插件，解决两个具体问题：一是每次对话都要手写一长串约束与规范，二是临时写下的需求往往过于简略，模型只能靠猜。

它做两件事：提交请求之前，把命中的规则文本追加到这条用户消息末尾；输入框旁的鲸鱼按钮，可以把草稿扩写成更完整、可执行的提示词，并支持「对比原文」与「还原」。

规则匹配与合并全部在本地完成，不额外调用模型；只有点击鲸鱼优化时才会走一次 LLM。它不替换系统提示词、不介入模型调用、也不改动 DSH 的会话结构：追加只落在「你这条消息的末尾」，关掉总开关即恢复原生行为。

## 功能特性

- **规则化追加**：每条规则声明「追加什么文本」「什么条件触发」「在哪些范围生效」，命中后追加到原话之后，原有内容不被覆盖。
- **触发条件**：关键词任一命中或全部命中、正则匹配、排除词；可按工作区、Agent 预设、Agent 精确限定作用范围。
- **去重与预算**：三种去重模式（once / always / turn）、单次条数上限、单条与总字符上限，超限截断并标注。
- **设置页**：总开关、优化模式、模型、字数上限、规则增删改与 JSON 编辑，保存即生效。
- **一键优化**：有选中文本时只优化选中部分，未选中时优化全文；结果回填输入框，可对比原文、可还原。
- **可观测**：状态接口给出健康度、规则命中与优化统计，便于排查「为什么没生效」。
- **零依赖**：不引入任何 npm 运行时依赖，源码即产物。

## 目录结构

```
dsh-TSC-MAX/
├── lib/                     # 运行时：host 与 client 两半
├── docs/                    # 设计文档
│   └── icon/                # 鲸鱼图标尺寸矩阵与对照图
├── scripts/                 # 离线脚本
│   └── preview/             # 图标路径导出与光栅化
├── test/                    # node:test 单元测试
├── cordis.patch.yml         # DSH bundle 装载补丁
└── package.json
```

## 环境要求与安装

- **DSH**：需要具备 `settings.section`、输入框插槽等能力的桌面版本。
- **Node.js ≥ 20**（本机验证 24.21.0）；`pnpm` 仅在用插件管理安装时需要。
- **无 npm 依赖**，也不需要构建步骤。

安装任选其一：

1. 在 DSH 的插件管理里「安装本地路径」，选中本目录，装完重载插件并刷新页面；
2. 在 profile 的 `package.json` 里加 `"dsh-tsc-max": "link:<本目录绝对路径>"`，并把 `dsh-tsc-max` 登记进 `dsh.profile.bundles`；
3. 手工把 `cordis.patch.yml` 的条目并进 profile 的 patch 层。

装好之后建议先请求一次状态接口，确认 `routes.status` 为 `true`、规则条数符合预期，再看设置页里的「提示词增强」入口是否出现。

## 使用方法

在 `~/.dsh/tsc-max/rules.json` 写全局规则（工作区级规则放 `<工作区>/.dsh-tsc-max.json`）：

```json
{
  "version": 1,
  "rules": [
    {
      "id": "always-json",
      "enabled": true,
      "priority": 100,
      "text": "输出必须是合法 JSON，不要包裹解释文字。",
      "dedupe": "once",
      "trigger": { "mode": "any", "keywords": ["json", "接口"], "regex": [], "exclude": [] },
      "scope": { "workspaces": [], "presets": [], "agents": [], "excludeWorkspaces": [] }
    }
  ]
}
```

保存后下一次提交即生效；需要确认状态时请求：

```bash
curl http://127.0.0.1:<端口>/dsh-tsc-max/api/status
```

本地自测：`npm test` 跑单元测试，`npm run simulate` 做离线演练（命中、去重、截断各走一遍）。

## 配置说明

配置默认值定义在 `lib/config.js`：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `rulesPath` | `""` | 全局规则文件，留空用 `~/.dsh/tsc-max/rules.json` |
| `projectRulesName` | `.dsh-tsc-max.json` | 工作区级规则文件名 |
| `maxAppendedChars` | `8000` | 单次注入总字符上限 |
| `maxRulesPerSubmit` | `8` | 单次最多生效规则条数 |
| `dedupe` | `once` | 去重模式：once / always / turn |
| `logLevel` | `warn` | 日志级别 |
| `statusRoute` | `true` | 是否挂状态接口 |
| `optimize.mode` | `enhance` | 鲸鱼优化模式 |
| `optimize.maxChars` | `12000` | 待优化文本上限 |
| `optimize.maxTokens` | `2000` | 优化输出 token 上限 |

覆盖优先级：设置页写入的 `~/.dsh/tsc-max/config.json` > profile patch 配置 > 上述默认值。

去重与预算的关系：`dedupe=once` 时同一规则在一个会话里只追加一次，`turn` 每轮追加一次，`always` 每次都追加；条数与字符上限先按 `priority` 排序再截断，被跳过的规则会记进状态接口，方便核对「为什么这条没生效」。

## 许可证说明

`package.json` 声明 **MIT**；仓库根目录当前没有 `LICENSE` 文件，版权人与年份待项目作者补充。

## 待补充

- `LICENSE` 的版权人与年份。
- GitHub 仓库地址与默认分支名。
- 已验证的 DSH 版本区间（目前仅在一个版本上跑过真机验证）。

---

更细的工作原理、规则字段、异常矩阵与逐版本维护记录见 [docs/maintenance-log.md](docs/maintenance-log.md)。
