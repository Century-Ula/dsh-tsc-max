# dsh-TSC-MAX（3.6.2）

> DSH 提示词增强插件：按规则把补充提示词追加进你提交的消息，再配一颗输入框里的「一键优化」鲸鱼。

## 功能说明

dsh-TSC-MAX 解决两件具体的事。第一，**规则化追加**：每条规则声明「追加什么文本」「什么条件触发」「在哪些范围生效」，命中后把文本追加到这条用户消息的末尾，原有内容不被覆盖；触发可用关键词任一/全部命中、正则、排除词，作用范围可按工作区、Agent 预设、Agent 精确限定。第二，**一键优化**：输入框旁的鲸鱼按钮把草稿扩写成更完整可执行的提示词，有选中文本时只优化选中部分，未选中时优化全文，结果回填后可「对比原文」与「还原」。规则匹配与合并在本地完成，不调用模型；只有点鲸鱼优化才走一次 LLM。它不替换系统提示词、不介入模型调用、不改会话结构，关掉总开关即恢复原生行为。另有**去重与预算**（`once / always / turn` 三种去重、单次条数上限、单条与总字符上限，超限截断并标注）与**可观测性**（状态接口给出健康度、规则命中与优化统计）。

## 安装方式

要求 DSH 具备 `settings.section` 与输入框插槽能力，**Node.js ≥ 20**（本机验证 24.21.0，`npm` 11.19.0）；无 npm 运行时依赖，源码即产物，不需要构建步骤。三选一：

1. DSH 插件管理「安装本地路径」选中本目录，装完重载插件并刷新页面；
2. profile 的 `package.json` 加 `"dsh-tsc-max": "link:C:/SSP/E/dsh-TSC-MAX"`，并把 `dsh-tsc-max` 登记进 `dsh.profile.bundles`；
3. 把 `cordis.patch.yml` 的 `- id: dsh-tsc-max` 行并进 profile patch 层。

打包产物 `dsh-tsc-max-3.6.2.zip` 随本仓库 Release 附件发布（下载：https://github.com/Century-Ula/dsh-tsc-max/releases/tag/v3.6.2），本地生成位置 `C:/SSP/E/releases/dsh-tsc-max-3.6.2.zip`。

## 使用方法

离线演练，不连 DSH、不联网、只写系统临时目录，可反复执行：

```bash
cd dsh-TSC-MAX
node scripts/simulate.mjs
```

本机实测末两行为：

```text
不命中场景: changed=false reason=没有命中的规则
作用范围外场景: changed=false reason=没有命中的规则 skipped=careful-scope(不满足作用范围（workspace/preset/agent）)
```

真实使用：把规则写进 `~/.dsh/tsc-max/rules.json`（工作区级放 `<工作区>/.dsh-tsc-max.json`），保存后下一次提交即生效：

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

## 配置项说明

默认值定义在 `lib/config.js`；覆盖优先级为 `~/.dsh/tsc-max/config.json`（设置页写入）> profile patch 配置 > 默认值。

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `rulesPath` | `""` | 全局规则文件，留空用 `~/.dsh/tsc-max/rules.json` |
| `projectRulesName` | `.dsh-tsc-max.json` | 工作区级规则文件名 |
| `maxAppendedChars` | `8000` | 单次注入总字符上限 |
| `maxRulesPerSubmit` | `8` | 单次最多生效规则条数 |
| `dedupe` | `once` | 去重模式：`once` / `always` / `turn` |
| `logLevel` | `warn` | 日志级别：`silent` / `warn` / `info` / `debug` |
| `statusRoute` | `true` | 是否挂状态接口 |
| `createRulesFile` | `true` | 规则文件缺失时是否自动创建 |
| `optimize.mode` | `enhance` | 鲸鱼优化模式：`enhance` / `polish` / `tighten` / `structure` |
| `optimize.maxChars` | `12000` | 待优化文本上限 |
| `optimize.maxTokens` | `2000` | 优化输出 token 上限 |
| `optimize.temperature` | `0.3` | 优化采样温度 |
| `optimize.timeoutMs` | `90000` | 单次优化超时 |
| `optimize.model` | `null` | 指定优化模型，`null` 用宿主默认 |

## 版本与更新记录

- **3.6.2**：修复一键优化守卫误判——有标记时只验收标记内正文，标记外的自述不再导致合法答案被重试或误报 `REASONING_LEAK`；真正无标记或标记内自述的答案仍被拒绝。新增不含草稿/模型原文的尝试诊断日志。129 项测试通过；固定延迟替身受控复测通过，真机修复后多轮实测仍待补采。
- **3.6.0**：输入框鲸鱼换成官方鲸鱼图形，`compact`/`detail` 两档同形（调用方与测试签名不变）。
- **3.5.0**：输入框那排图标放大到 20px。
- **3.4.0**：优化器默认产出「可执行规格」，而非泛泛的润色稿。
- **3.3.0**：图标放大 + 提示词加强。
- **3.2.0**：一键优化的四个状态定稿。
- **3.0.0**：新增 `POST /dsh-tsc-max/api/optimize` 与 `GET|PATCH|DELETE /dsh-tsc-max/api/config`。
- 逐版本维护记录见 `docs/maintenance-log.md`；图标尺寸矩阵见 `docs/icon-design.md`；旧版说明全文保留在 `docs/README.full.md`。
