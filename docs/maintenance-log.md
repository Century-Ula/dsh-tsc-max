# dsh-TSC-MAX 维护日志

> 本文是项目历史：v2.0 → v3.6 每个版本改了什么、踩过哪些坑、真机验证记录。
> 面向使用者的说明见 [README](../README.md)；图标设计见 [icon-design.md](icon-design.md)。

**提示词增加插件（Prompt Augmenter）**：为 DeepSeek Harness（DSH）增加一套「按条件追加提示词」的能力。
你可以写若干条规则，声明**要追加什么文本**、**什么条件下触发**、**在哪些工作区/预设/助手生效**；
当用户在会话里提交请求时，命中的规则会被**追加到这条用户消息的末尾**，模型读到的就是你原话 + 规则。

> 命名说明：展示名与目录名是 `dsh-TSC-MAX`，但**包名必须是 `dsh-tsc-max`**——npm 包名不允许大写字母，
> 而 DSH 用包名定位模块。两者指同一个插件。

- 入口：`lib/index.js`（host 侧）+ `lib/client.js`（输入框右侧的小鲸鱼 + 设置页区块）
- 注入事件：`agent/pre-step`（提交请求、进入某一步之前的唯一提交点）
- 路由：`GET /dsh-tsc-max/api/status`、`GET|PUT /dsh-tsc-max/api/rules`、
  `POST /dsh-tsc-max/api/rules/toggle`、`POST /dsh-tsc-max/api/client-hello`、
  `POST /dsh-tsc-max/api/optimize`（v3.0.0）、`GET|PATCH|DELETE /dsh-tsc-max/api/config`（v3.0.0）
- 规则文件：`~/.dsh/tsc-max/rules.json` + `<工作区>/.dsh-tsc-max.json`
- 运行时覆盖：`~/.dsh/tsc-max/config.json`（设置页写入，优先于 profile patch）

---

## 0. v3.5.0：输入框那排图标放大到 20px

《图标放大_优化提示词.txt》要求：图标 20–24px、点击热区 ≥32×32、统一尺寸轴、不改布局与交互、
100%–150% 缩放与 1280×720 不错位。这次是**纯客户端 CSS 覆盖**：不碰宿主文件、不改 DOM、不绑事件。

- **尺寸轴**：在 `[data-composer-card]` 上声明两个变量 —— `--tscm-icon-size: 20px`、`--tscm-hit-size: 32px`。
- **具名目标**（宿主公开属性，class 名是 CSS Modules 哈希不能选）：
  `button[aria-haspopup="listbox"]`（加号）、`button[aria-busy]`（发送 / 停止）、`.tscm-whale-btn`（鲸鱼，命中区 32 → 34，与发送键同高）。
- **同排席位**：`div:has(> div > button[aria-haspopup="listbox"]) button:has(> svg)` 兜住盾牌 / 文档 / 钥匙等插件图标；
  不支持 `:has()` 时浏览器整条丢弃，最坏退化成「不放大」，不会让输入框消失。
- **可自证**：挂载后 400ms / 1600ms 各发一次 `beacon('metrics')`，把行内每个按钮的 `{w,h,icon}` 送回
  `GET /dsh-tsc-max/api/status` 的 `clientBeacons` —— 尺寸验收看数据，不靠肉眼。
- **验收**：`node --test test/*.test.mjs` 126 项全绿；行内按钮 ≥32px、svg 20px；行高只增 ≤2px。

## 0.1 v3.4.0：优化器默认产出「可执行规格」

用户给了一份对照报告（`提示词优化分析报告.docx`）和一个目标产物（`图标放大_优化提示词.txt`），
把「感觉图标有点小呀。」扩写成 背景 / 调整范围 / 具体要求 / 输出格式 / 验收标准 五段式，作为验收基准。

- **新模式** `enhance`（默认）：首句祈使句写「对象 + 动作 + 目标状态」，正文固定五段，至少一处量化阈值
  （比例区间 / 像素区间 / 最小热区 / 分辨率），并显式写「不改什么」；寒暄、情绪、提问不硬套五段。
- **护栏随模式放宽**：`needsStrictRetry()` 在 enhance 下的跑飞阈值从 5× 提到 30×（下限 4000 字），
  否则合法扩写会被当成自述丢掉；其余守卫（标记、语言、长度 <2）不变。
- **验收实调**：「感觉图标有点小呀。」9 → 709 字，五段齐全，含 10%–20%、44×44px、≤1px 等可核对数值；
  带约束的草稿（JWT / 2 小时 / 不改 refresh）43 → 871 字，约束原样保留、改为 7200 秒并列出零改动证据。
- 设置页模式下拉新增「增强」，默认选中；测试 124 通过。

## 0.0 v3.3.0：图标放大 + 提示词加强

- **图标**：输入框里的鲸鱼 18px → **22px**（detail 档），命中区 28 → **32px**，与 chips 间距 6 → **8px**。
- **优化提示词**：主干改成"增强优化"口径——完整保留原意/主题/约束/输出类型，补必要上下文、
  明确任务范围与执行要求与期望输出格式、消除歧义与冗余；并把"补上下文 ≠ 新增需求"写成独立边界
  （否则"增强"会退化成替用户发明需求）。

下面 0.1 起描述的是 v3.2.0 引入的一键优化流程本身，v3.3.0 没有改交互：

v3.0.0 把「鲸鱼」从**面板入口**改成了功能本身，并把规则面板搬进设置页；v3.2.0 补齐了交互状态机：

| | v2.x | v3.2.0 |
| --- | --- | --- |
| 点鲸鱼 | 打开浮层面板 | **一键优化当前草稿** |
| 规则面板 | composer 上方的浮框（会被裁切） | 设置 → 插件 → **提示词增强**（v3.1.0 起与设置页同构） |
| 按钮状态 | 常驻可点 | 跟随草稿：**空内容直接不渲染**，有字才出现；优化中不可再点 |

### 0.1 一次点击发生什么

```
草稿（useInput(state => state.draft)）
   │  点鲸鱼
   ▼
POST /dsh-tsc-max/api/optimize { text, mode? }
   │  宿主 llm.stream({ provider, model, messages, system, temperature, maxTokens, signal })
   ▼
{ ok:true, text, mode, model, chars } ──► inputActions.setDraft(text) + persistDraft()
   │
   └─ 不自动发送：发不发、改不改，仍然由用户按回车那一句话决定
```

- 回填只走宿主的 `inputActions.setDraft()`（内部是更新编辑器），**不会**用 setState 绕过输入框；
  宿主没有 `setDraft` 时按钮给一句明确报错，而不是假装成功。
- 成功后旁边出现「还原」chip（8 秒），点一下回到优化前那版文字。
- 任何失败（超时/上游报错/未配置模型）都只显示在那枚 chip 里，草稿保持原样。
- 关页面/关会话会把请求 abort 掉，模型调用不会白跑。

### 0.2 四种模式与硬约束

| mode | 做什么 |
| --- | --- |
| `enhance`（默认，v3.4.0） | 把模糊反馈升级成可执行规格：首句祈使句 + 背景 / 调整范围 / 具体要求 / 输出格式 / 验收标准；至少一处量化阈值 |
| `polish` | 保持原意与信息量不变，修病句、指代不清、术语不一致 |
| `tighten` | 不丢关键信息的前提下压缩，删重复/废话/客套 |
| `structure` | 不新增需求的前提下重排结构：目标、约束与边界、交付物与验收点 |

`enhance` 的来历：用户给了一份「原句 → 可执行规格」的对照报告（「感觉图标有点小呀。」→ 背景 /
调整范围 / 六条具体要求 / 三条输出格式 / 一句验收标准），要求优化器默认产出这个形态。验收用例就是这句话：
实调 9 → 709 字、五段齐全，带「放大 10%–20%」「热区不小于 44×44px」「同级误差 ≤1px」这类可核对数值。

硬约束写在 `lib/optimize.js` 的 `buildSystemPrompt()`：保留全部目标/约束/边界/专有名词/
代码/命令/路径/数字；不新增用户没提的需求；不解释不寒暄；使用原文语言；「不要/禁用/必须/仅限」原样保留。
「一句话的草稿只做轻微润色」只对 `polish` / `tighten` / `structure` 成立：`enhance` 的职责恰恰是把一句话的
明确诉求扩写成规格，所以长度护栏随模式放宽（`needsStrictRetry()` 在 enhance 下阈值 ×6）。回答还要经过 `cleanOutput()`：去掉 `优化后：`
前缀、``` 围栏和成对引号，保证回填进去的只有提示词本身。

### 0.2.1 一个真机缺陷与它的修法

第一次真机调用，deepseek-flash 把思考过程也写进了答案（16 字草稿回了 464 字，前半段是英文推理）。
现在答案必须落在 `<<<PROMPT>>>…<<<END>>>` 之间：有标记只取标记内；没标记就删自述行；
仍然可疑就用 `temperature: 0` 重试一次；两次都泄漏则返回 `REASONING_LEAK`——
**宁可让用户点第二次，也不把推理写进输入框**。

### 0.3 用哪个模型

默认**跟随当前会话的默认模型**（`agentDefaultModel.currentSelection()`），也就是输入框上显示的那一个；
设置页可切到自定义 `optimize.model = { provider, model }`。拿不到模型时返回 `NO_MODEL`（409）并提示，
不会偷偷换一个模型。

### 0.4 设置页内容

位置：**设置 → 插件 → dsh-TSC-MAX**（`settings.section`，order 16，紧跟 `plugins` 之后）。

- 鲸鱼一键优化：总开关、模式、模型、输入上限、输出上限、llm 可用性、成功/失败统计
- 提示词规则（追加）：规则列表（带启停）、JSON 编辑器（保存/放弃）、规则文件路径
- 诊断：状态路由 / API 是否挂载、客户端信标、刷新

页面上的改动写进 `~/.dsh/tsc-max/config.json`（原子写入：tmp + rename），**只接受白名单字段**：
`enabled / logLevel / dedupe / maxAppendedChars / maxRulesPerSubmit / optimize.*`。
规则文件路径、项目规则名这类字段只属于 patch 与规则文件本身，不给页面改。
这一层优先于 profile patch、字段级深合并；「清除页面内配置」= 删掉该文件、回到 patch 值。

---

## 1. 工作原理

```
用户提交 ──► agent/pre-step ──► 读规则(全局+项目, mtime 热重载)
                                   │
                                   ├─ 触发条件：本轮用户文本是否命中关键词/正则
                                   ├─ 作用范围：当前会话的 workspace / preset / agent 是否在内
                                   ├─ 去重：本会话是否已经注入过同一条同版本
                                   └─ 预算：条数与字符数是否还够
                                   │
              { ...decision, messages } ◄── 命中的规则被拼成一个文本块，追加到
                                             本轮「用户原文」消息的末尾（原消息克隆，
                                             原文内容一个字都不改）
```

三条设计约束，也是本插件与 DSH 现有流程兼容的基础：

1. **只加在末尾，不改原文。** 追加块永远排在用户原话之后，原文的 `content` 块原样保留；
   不重写、不替换、不插入到中间，因此不会覆盖或曲解用户原意。
2. **只动「本轮提交」这一条消息。** 不注入 system prompt、不注入历史消息、不注入工具结果
   （系统提示词里追加会干扰 prefix cache、也会和别的插件抢位置；追加的历史消息会被模型当成用户新指令）。
3. **不改写模型请求。** `llm/stream` 阶段的请求是深度冻结、且必须是会话日志的纯函数，
   任何插件都不该改写它；本插件只在 `agent/pre-step` 决定「进入这一步的消息长什么样」。

退出前（`pre-step` 之后）没有副作用：不发网络请求、不写工作区文件、不注册工具。

---

## 2. 安装

DSH 的 profile 由「包 + bundle 补丁层」组成；本插件自带 `dsh.bundle.patch`，因此**推荐用插件管理安装**：
它一步完成「写 profile 依赖（`link:C:/SSP/E/dsh-TSC-MAX`）→ 选入 `dsh.profile.bundles` → 激活补丁层」。

### 2.1 推荐：插件管理装本地路径（即时生效）

```js
plugin_manager({ action: 'install_bundle', target: 'C:/SSP/E/dsh-TSC-MAX' })
```

等价 CLI：`dsh plugin add C:\SSP\E\dsh-TSC-MAX`。
返回 `application: "applied"` 表示已经在跑；返回 `"restart-required"` 就按提示重启 DSH。
装好后本插件会出现在「插件管理」里，可单独开关，也可在 profile patch 覆盖配置（见 §3）。

### 2.2 验证

```bat
curl http://127.0.0.1:49801/dsh-tsc-max/api/status
```

`loaded: true`、`health.preStep: true`、`rules.count` 正常即成功。日志在
`C:\Users\admin\.dsh\tsc-max\tsc-max.log`（每次加载写 `--- apply() 进入` 与 `--- apply() 完成`）。

### 2.3 手工安装（不推荐：新条目必须重启）

```bat
:: 1) 把包链接进 profile node_modules（junction，改代码即改运行中的插件）
powershell -NoProfile -Command "New-Item -ItemType Junction -Path \"$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-tsc-max\" -Target 'C:\SSP\E\dsh-TSC-MAX'"
:: 2) 在 cordis.patch.yml 顶层数组里追加 - insert / - id + name 条目，然后重启 DSH
```

> **实测坑位（2026-12-06）**：往 `cordis.patch.yml` 里手工新增一个**此前不存在**的条目，
> DSH 不会热加载它——`GET /dsh-tsc-max/api/status` 一直 404、插件日志一行也不生成（`touch` 也不触发）。
> 而**已存在条目**的 `- id: dsh-tsc-max` + `config:` 覆盖是**热生效**的（实测改完下一轮即按新配置重新 apply）。
> 结论：**装用 2.1，配用 patch 覆盖**。

---

## 3. 配置项

写在 profile patch 的 `- id: dsh-tsc-max` 行的 `config:` 下（**热生效**：保存后插件会用新配置重新 apply，无需重启）；
若运行环境能解析到 `@deepseek-ai/schemastery`，同一份 schema 也会出现在 DSH 设置页。

| 键 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 总开关。`false` 时**完全不介入**（连 `next()` 之外的活都不干）。 |
| `rulesPath` | string | `""` → `~/.dsh/tsc-max/rules.json` | 全局规则文件路径，支持 `~`。 |
| `projectRulesName` | string | `.dsh-tsc-max.json` | 工作区根目录下的项目级规则文件名；同 `id` 覆盖全局规则。 |
| `maxAppendedChars` | number | `8000` | 单次提交追加内容的总字符预算（含标记与分隔符）。 |
| `maxRulesPerSubmit` | number | `8` | 单次提交最多注入几条规则。 |
| `dedupe` | `once` \| `always` \| `turn` | `once` | 规则未显式写 `dedupe` 时的默认策略。 |
| `logLevel` | `silent` \| `warn` \| `info` \| `debug` | `warn` | 日志级别。**任何级别都不记录规则正文**，只记 id/字符数/跳过原因。 |
| `statusRoute` | boolean | `true` | 是否注册 `/dsh-tsc-max/api/status`。 |
| `createRulesFile` | boolean | `true` | 全局规则文件缺失时自动写一份「带禁用示例」的模板。 |

### 3.1 v3.0.0 新增的 `optimize.*`

| 键 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `optimize.mode` | `enhance` \| `polish` \| `tighten` \| `structure` | `enhance` | 一键优化的改写策略（见 §0.2）。 |
| `optimize.model` | `{ provider, model }` \| `null` | `null` | `null` = 跟随会话默认模型；否则用指定模型。 |
| `optimize.maxChars` | number | `12000` | 允许优化的草稿上限（字符），超出返回 `TOO_LONG`（413）。 |
| `optimize.maxTokens` | number | `2000` | 模型输出上限。 |
| `optimize.temperature` | number | `0.3` | 改写温度，越低越接近原文。 |
| `optimize.timeoutMs` | number | `90000` | 单次优化超时，超时返回 `TIMEOUT`（504）。 |

**设置页覆盖层**：`~/.dsh/tsc-max/config.json` 由设置页写入，优先级高于 patch 行，字段级深合并；
删掉该文件即回到 patch 值。写入是原子的（tmp + rename），只接受白名单字段。

**进程级应急开关**：环境变量 `DSH_TSC_MAX=0` 可在不改进程配置的情况下关掉注入，`=1` 强制打开。

推荐首次使用只写三行：

```yaml
   - id: dsh-tsc-max
     name: dsh-tsc-max
     config: {}
```

---

## 4. 规则

### 4.1 文件格式

全局文件（`~/.dsh/tsc-max/rules.json`）：

```json
{
  "version": 1,
  "enabled": true,
  "rules": [
    {
      "id": "json-out",
      "enabled": true,
      "priority": 100,
      "text": "回答里若出现代码，必须是可直接运行的完整片段，并注明语言。",
      "dedupe": "once",
      "trigger": { "mode": "any", "keywords": ["json", "接口"], "regex": ["\\bAPI\\b"], "exclude": ["不要json"] },
      "scope": { "workspaces": ["C:/SSP/*"], "presets": [], "agents": [], "excludeWorkspaces": ["C:/SSP/E/secret"] }
    }
  ]
}
```

顶层也可以是裸数组（`[ {...}, {...} ]`），等价于 `{ "rules": [...] }`。
`enabled: false` 写在**文件顶层**表示整个文件停用（用于临时整组关掉）。

项目级文件放在**会话工作区根目录**：`.dsh-tsc-max.json`（文件名可用 `projectRulesName` 改）。
它和全局文件结构完全一样；**同一个 `id` 以项目文件为准**，其余规则两边合并。

### 4.2 单条规则字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | ✅ | `^[a-z0-9._-]{1,32}$`。去重、覆盖、日志、标记都以它为准。 |
| `text` | ✅ | 要追加的正文，≤ 20000 字符。原样追加（仅去掉首尾空白）。 |
| `enabled` | | 默认 `true`。 |
| `priority` | | 越大越靠前，默认 `0`；同优先级按 `id` 排序。 |
| `dedupe` | | `once` / `always` / `turn`，覆盖全局 `dedupe`。 |
| `maxChars` | | 本条正文的字符上限，超出按预算截断并加截断标记。 |
| `separator` | | 本条块前面的分隔符，默认 `"\n\n"`（空字符串 = 紧贴）。 |
| `trigger` | | 触发条件，见 4.3。 |
| `scope` | | 作用范围，见 4.4。 |

**规则里的 `id` 或 `text` 缺失、`id` 不合规、`text` 过长 ⇒ 该条被跳过并记一条错误；
一条规则写错不会影响同文件其它规则。**

### 4.3 触发条件 `trigger`

| `mode` | 语义 |
| --- | --- |
| `any`（默认） | 任一 `keywords` 命中，或任一 `regex` 命中 |
| `all` | 列出的**每个** keyword 和**每个** regex 都必须命中 |
| `always` | 不看文本，只要范围允许就触发（很适合「本工作区永远追加」的规则） |

- `keywords`：子串匹配，大小写不敏感（`JSON`/`json` 等价）。
- `regex`：JS 正则，忽略大小写；**写错的正则只丢该条正则**并记警告，不影响整条规则。
- `exclude`：**否决**列表，命中任意一个就直接不触发——即使 `mode: always` 也一样。
- 非 `always` 模式下，`keywords`、`regex`、`exclude` 全空 ⇒ **永不触发**（半成品规则不该悄悄作用于所有请求）。

匹配对象是**本轮用户提交的文本**（本轮进入这一步的所有消息的文本块拼接），不含历史消息、不含工具输出。

### 4.4 作用范围 `scope`

| 键 | 语义 |
| --- | --- |
| `workspaces` | 会话工作区必须落在其中之一。目录匹配规则：精确、**前缀（父目录覆盖子目录）**、`*`/`**`/`?` 通配；带通配的目录模式**同时覆盖其子目录**。 |
| `excludeWorkspaces` | 命中即排除，优先级最高。 |
| `presets` | 助手预设 id 白名单（读 `agentPresets.presetForSession`）。 |
| `agents` | 助手/会话 id 白名单，支持 `*` 与通配。 |
| 空数组 | 该维度**不限制**。 |

路径比较统一把 `\` 归一成 `/`、去尾斜杠、忽略大小写（Windows 友好）。

### 4.5 去重

| 模式 | 行为 |
| --- | --- |
| `once`（默认） | 同一会话里同一条规则的**同版本**只注入一次。判定依据有两条：① 会话历史/本轮文本里出现过标记 `[dsh-tsc-max:<id>#<rev8>]`（重启后仍有效）；② 进程内会话记账。**正文改了（rev 变了）则允许再注入一次**。 |
| `always` | 每次命中都注入。 |
| `turn` | 同一轮（turn）内只注入一次；下一轮可再次注入。 |

另外有两条「不重复」的保险：

- 同样正文的两条规则（不同 id）只注入优先级高的那条；
- 规则正文（≥8 字符）已经出现在本轮文本/历史里（用户自己写进去了）⇒ 跳过，不重复追加。

---

## 5. 输入 / 输出行为

### 5.1 契约

| 方向 | 内容 |
| --- | --- |
| 输入（来自 DSH） | `agent/pre-step` 的 `payload`：`{ agent, messages, turn, step, signal, modelSelection }`；其中 `messages` 是宿主准备进入这一步的消息。 |
| 输入（来自用户配置） | 全局/项目规则文件、插件配置；会话工作区、助手预设、会话 id（只读服务）。 |
| 输出 | 二选一：① `decision` **原样返回**；② `{ ...decision, messages }`，其中只替换「本轮用户原文」这一条，其余消息与 `id`/`source`/时间戳都不变，`kind`/`startsRequestSeries` 保持。 |
| 可观测 | `/dsh-tsc-max/api/status`（只读 JSON）、`~/.dsh/tsc-max/tsc-max.log`。 |

### 5.2 追加块长什么样

用户原文之后是一个（或多个）带标记的文本块：

```

[dsh-tsc-max:json-out#37045337]
回答里若出现代码，必须是可直接运行的完整片段，并注明语言。
[/dsh-tsc-max:json-out]
```

- 标记里的 `rev` 是正文指纹，用于「正文改了才允许再次注入」。
- 标记同时让**模型**看得出这是附加规则而不是用户原话，也让**插件**下次能在历史里认出它。
- 超出预算时正文被截断，并带后缀 `…[dsh-tsc-max:truncated]`（截断永远显式，不静默）。

### 5.3 什么时候不介入

- 插件 `enabled: false`（配置或 `DSH_TSC_MAX=0`）；
- `decision.kind !== 'enter'`（这一步被别的插件拒掉了）；
- 本轮消息没有文本（纯图片/文件提交）⇒ 不追加，避免污染非文本请求；
- 没有任何规则命中，或命中了但被去重/预算挡掉；
- 规则文件读不懂（此时按「没有规则」处理，且**不阻断本轮**）。

---

## 6. 与现有 DSH 流程的兼容要求

| 对端 | 兼容方式 |
| --- | --- |
| `agent/pre-step` 签名 | 依赖 `(payload, next) => Promise<PreStepDecision>`，`PreStepDecision = {kind:'reject'} \| {kind:'enter', messages, startsRequestSeries?}`。**必须先 `await next()`**，只在 `kind === 'enter'` 时改 `messages`；其它分支一律透传。 |
| `dsh-ops` 的 step-tail 注入 | 对方在本轮末尾追加 `source.kind = 'dsh-ops:step-tail'` 的消息；本插件挑目标时**只认 `source.kind === 'user'` 的用户消息**，不会去装饰别人的合成消息。谁先谁后都安全。 |
| `dsh-flash-presets` 投递门 | 对方在 `agent/turn-stopping` 上记账、不改 `pre-step` 的消息，事件面不重叠。 |
| `dsh-agent-butler` | 用 `webServer` 路由（`/butler/...`）与 `agent/inbox/inserted`；本插件路由是 `/dsh-tsc-max/api/status`，注册失败会降级为「没有路由」而不是抛错。 |
| 模型请求 | **不改写 `llm/stream` 的请求**（深度冻结、必须是会话日志纯函数）。追加只发生在消息进入这一步之前，日志仍是纯函数。 |
| prefix cache | 只在**用户消息末尾**追加，system prompt 完全不动；命中 `once` 的规则在同一会话只追加一次，因此长会话里缓存前缀不会被反复打断。 |
| Web / CLI | host 侧插件，对两种前端行为一致；不发客户端模块，不依赖 `window.__DSH_BOOT__`。 |
| 原生 DSH | 只用 `ctx.on` / `ctx.effect` / `ctx.get(...)` 可选服务（`workingDirectory`、`agentPresets`、`webServer`），不静态 import `@deepseek-ai/*`（link 安装时那些包不可解析，静态 import 会让插件静默消失）。 |

---

## 7. 异常处理

「任何异常都不能弄坏用户这一轮」是硬约束：`planInjection` 抛错 ⇒ 记录 + **原样返回 decision**。

| 情况 | 处理 |
| --- | --- |
| 全局规则文件不存在 | `createRulesFile: true` 时写一份带禁用示例的模板；否则视为没有规则。 |
| 规则文件 JSON 写坏 | 记错误、该文件按「0 条规则」处理（不会一直沿用旧内容骗你），本轮不阻断。 |
| 单条规则非法（缺 id/text、id 违规、text 超长） | 跳过该条 + 记原因，同文件其它规则照常工作。 |
| 正则写错 | 丢弃该条正则 + 记警告，规则其余部分照常。 |
| 规则条数 > 200 / 正文 > 20000 字符 | 截到上限并记错误，不整体失败。 |
| 路径/预设/助手服务缺失 | 该维度视为「未知」：`workspaces`/`presets`/`agents` 非空的规则**不触发**（宁可不加，也不在错误的地方加）。 |
| 预算不足 | 先截断正文，再整条跳过；跳过原因进 `skipped` 与 debug 日志。 |
| `logLevel` 之外的非法值 / 配置字段类型不对 | 归一化时回落到默认值（`normalizeConfig` 是全函数）。 |
| 日志文件写不进去 | 吞掉异常，只影响诊断，不影响注入。 |
| 状态路由被占用 / `webServer` 不可用 | 记 warn，降级为「无路由」，注入照常。 |
| 会话状态表过大 | 最多跟踪 64 个会话、每会话 500 条记账，超出丢最旧的。 |
| 规则正文含用户原文 | 规则是**纯追加**，永远不会替换或改写原文。 |

---

## 8. 状态与日志

`GET /dsh-tsc-max/api/status`（只读，不含规则正文）：

```json
{
  "loaded": true, "enabled": true, "version": "2.0.0",
  "stats": { "steps": 12, "injected": 5, "skipped": 3, "errors": 0, "lastStepAt": 1769000000000 },
  "rules": { "count": 3, "ids": [{ "id": "json-out", "rev": "37045337", "origin": "global", "dedupe": "once", "trigger": "any", "workspaces": ["C:/SSP/*"] }], "files": [...], "errors": [] },
  "recent": [{ "at": "...", "turn": 4, "ids": ["json-out"], "chars": 78, "candidateChars": 24 }]
}
```

`~/.dsh/tsc-max/tsc-max.log`：加载/注销、注册失败、注入记录（id + 字符数 + turn）、跳过原因、异常栈；
按 256KB 截到最近 128KB。`logLevel: debug` 会记录「为什么没注入」的逐条原因，排查首选。

---

## 9. 卸载

- 只想停用：「插件管理」里关掉本 bundle，或 `plugin_manager({ action: 'set_bundle', target: 'dsh-tsc-max', enabled: false })`——立刻不再注入；
- 彻底移除：`plugin_manager({ action: 'remove_bundle', target: 'dsh-tsc-max' })`（清依赖、清 bundle 选择、卸补丁层）；
- 规则与日志可以留着（`~/.dsh/tsc-max/`），下次装回来直接继续用。

---

## 10. 已知限制

- **只对「用户提交的文本」生效**：工具结果、系统提示、其它插件的合成消息都不会触发规则。
- **不写 system prompt**：规则以用户消息的一部分出现（这是为了不打断缓存、也不和别的插件争位置）；
  因此它是「强提示」而不是「系统级硬约束」。需要硬约束请用 system prompt 段落类插件。
- 纯附件消息（无文本块）不追加。
- 项目级规则文件只在**会话工作区根目录**查找，不支持多级搜索。
- 规则文件 UTF-8；BOM 会按 JSON 解析失败处理（会给出明确错误）。
- 界面只改**全局**规则文件；项目级 `.dsh-tsc-max.json` 需要在工作区里自己维护（有意如此：避免 UI 写到别人的仓库）。
- 界面入口属于客户端半身，安装/升级后需要刷新一次页面才会出现（页面内不会自己冒出来）。

---

## 11. 开发与测试

```bat
cd C:\SSP\E\dsh-TSC-MAX
node --test --test-isolation=none "test/*.test.mjs"   :: 92 个单测，无需 DSH 宿主
node scripts/simulate.mjs                             :: 离线演练：命中/去重/不命中/范围外
```

图标改动后重跑配图（`docs/icon-design.md` 里的四张图都由同一份几何渲染）：

```bat
node scripts/preview/paths.mjs           :: whale.js -> .preview/whale-spec.json
python scripts/preview/rasterize.py      :: 尺寸矩阵 / 变体 / 新旧对照
python scripts/preview/context.py        :: 控件语境（深浅主题 x 默认/hover/标题）
```

`test/` 覆盖：规则校验与合并、触发条件三模式与否决、路径/预设/助手作用范围、标记与三种去重、
预算与截断、目标消息选择（跳过别家合成消息）、原消息不可变、历史文本提取、规则 API（校验/备份/原子写/
方法校验/挂载容错）、客户端半身的挂载契约与空数据渲染。

模块划分：

| 文件 | 职责 |
| --- | --- |
| `lib/config.js` | 配置归一化（全函数）+ 守卫式 `Config` schema |
| `lib/rules.js` | 规则文件读取/校验/合并、mtime 缓存、`rev` 指纹 |
| `lib/match.js` | 触发条件与作用范围（纯函数） |
| `lib/merge.js` | 目标消息选择、不可变追加、去重标记、预算与截断 |
| `lib/plan.js` | 一次提交的完整编排（纯函数，测试与运行时共用） |
| `lib/index.js` | 宿主接线：`agent/pre-step`、状态路由、日志与健康信息 |
| `lib/api.js` | 规则 API：读取/校验/备份/原子写入，唯一写路径 |
| `lib/client.js` | 输入框入口（客户端半身）：规则开关、JSON 编辑、状态与统计 |
| `lib/whale.js` | 入口图标几何（`compact`/`detail` 两档 + `TRIM_SIZE`），`client.js` 内联副本由测试守着不漂移 |

---

## 12. 真机验证记录（2026-12-06，DSH 24.21.0 / Windows）

| 验证项 | 证据 |
| --- | --- |
| 加载 | `GET /dsh-tsc-max/api/status` → `loaded:true, health.preStep:true, routes.status:true`；日志有 `--- apply() 完成` |
| 命中注入 | 子会话回复里原样引用了探针正文与标记 `[dsh-tsc-max:probe-echo#c05a5d0a]`，并确认用户原话完整保留在前 |
| 去重 `once` | 同一会话第二轮：`injected` 不增、`skipped` +1，子会话回答「本轮末尾没有新增块」 |
| 关闭规则 | 规则 `enabled:false` 热生效（`rules.ids` 显示 `/off`），新会话回答「没有」，`injected` 不变 |
| 配置热覆盖 | patch 里 `- id: dsh-tsc-max / config: {enabled:false, logLevel:debug}` 保存后即按新配置重新 apply；移除后恢复 `enabled:true` |
| 不干扰他人 | 安装/热重载期间 `/roblox-blender-version` 仍 200；安装由插件管理器完成（`application: applied`） |
| 状态路由（v2.1.0） | `health.routes` → `{status:true, api:true}`；`GET /rules` 返回 `{exists,revision,count,rules[]}`，`PUT /rules` 写盘后 `count` 立即变化 |
| 界面写盘（v2.1.0） | 通过 `PUT /dsh-tsc-max/api/rules` 新增一条 `ui-probe` 规则，宿主 `rules.ids` 立刻从 1 条变 2 条，无需重启 |
| 注入回归（v2.1.0） | 子会话只收到「【TSC-MAX-UI 探针】…」时回「收到 / UI-PROBE-INJECTED-OK」，`recent` 记录 `ids:['ui-probe'] chars:109 candidateChars:1104` |
| 客户端半身 | 页面加载后 `/status` 的 `clientBeacons` 出现 `file → factory → apply → apply`；`clientModule.inGraph:true`、`entryUrl` 可取到 200（25 KB） |
| 冷启动路由（v2.2.0） | 日志顺序：`--- apply() 完成: status=false api=false` → `warn HTTP 路由暂未挂载（等待 webServer 服务）` → 13 ms 后 `状态路由已注册` / `规则 API 已注册`；`GET /status` 200，`health.routes {status:true, api:true}` |
| 客户端编入（v2.2.0） | `clientModule.inGraph:true`、`entryRev:041169d254d3`，取该 rev 的 `entryUrl` 得 200 / 28098 字节，内容含 `loader-ready`、`conversation.input.left`（即修复后的新代码） |
| 注入回归（v2.2.0） | 路由重构后新子会话回答「有」并原样引用追加行 `TSCMAX22-CANARY-8842 这一行是插件追加的。`，`recent` 记录 `ids:['canary22'] chars:89` |

---

## 13. 输入框入口（v2.1.0；图标 v2.7.0；拖动 v2.4.0；浮层面板 v2.5.0 —— v3.0.0 起改成「一键优化」，本节保留作历史）

> **图标：v3.6.0 起换成官方 DeepSeek 鲸鱼（图1）**，只换图形、尺寸/位置/热区不变，细节见 [docs/icon-design.md](docs/icon-design.md) §12。

输入框里**发送按钮左边**、紧贴模型选择器右侧，有一枚**鲸鱼** —— 那是本插件的入口
（鲸鱼右上角出现琥珀小点时表示规则文件还没加载成功；紧贴模型名前面的那个 ✨ 是模型自带的图标，别点错；
悬停按钮会显示 `dsh-TSC-MAX 提示词追加规则 · v<版本>`，可用来自证页面跑的是哪一版）。
点开后是一个 460px 的小面板：

| 区域 | 内容 |
| --- | --- |
| 顶部 | 生效状态灯（生效中 / 已停用）+ 关闭 |
| 统计 | 条规则 / 次注入 / 次去重跳过 / 已加载条数 |
| 「规则」页 | 每条规则一行：开关、id、正文、触发摘要、作用范围徽标。拨开关立即写盘，**下一轮提交即生效**，不用重启、不用改文件 |
| 「编辑 JSON」页 | 直接改全局规则文件，保存前先校验；坏 JSON 会在面板底部给出原因且**不会写盘**；保存时自动留一份 `rules.json.bak-<时间戳>`，最多保留 10 份 |
| 底部 | 版本、注入点、规则文件路径 |

**面板可以自由拖动**（v2.4.0）：按住面板顶部那一条（标题 + 状态一行）拖到任意位置，松手即记住
（`localStorage` 键 `dsh-tsc-max.panel.position`）；**双击顶部**复位回输入框上方。拖到视口外会自动夹回来
（边距 8px，面板比视口还大时也不会出现负坐标）——这条钳制逻辑是纯函数 `clampPanelPosition`，
由 `node --test` 直接验，不靠肉眼看。

**按钮与面板是两处注册**（v2.5.0）：鲸鱼按钮挂在 composer 的 `conversation.input.right`，
面板本身注册进宿主的框架级浮层 `shell.overlay`，两边用一个模块级 store（`panelStore`）联动。
原因见 §15：composer 会裁掉 `position: fixed` 的子节点，面板留在里面就是「按钮在、文字不显示」。

写入路径只有一个：`PUT /dsh-tsc-max/api/rules`（`lib/api.js`）——先校验，再备份，写临时文件后 rename，
所以中途崩溃不会留下半个文件。开关走 `POST /rules/toggle`，只翻转那一个 `enabled` 字段。

设计取舍：

- **追加而不是替换**：规则块永远接在用户原话之后，原话一个字不改（`mergeIntoMessage` 克隆消息与 blocks）。
- **只追加到用户消息**：不进 system prompt，避免和 butler / presets / delivery-gate 争段落、也避免打掉缓存。
- **客户端半身只 require('react')**：没有构建步骤，样式全部用宿主主题变量（`--dsw-alias-*`），跟随明暗与换肤。
- **挂载失败不拖垮聊天页**：`apply()` 整体 try/catch，失败只在控制台留一条 `[dsh-TSC-MAX] 客户端挂载失败`。

状态自检：刷新页面后 `GET /dsh-tsc-max/api/status` 的 `clientSeen` 会从 `null` 变成
`{"at":"...","version":"2.1.0","stage":"...","detail":""}`——这是「浏览器里那半个插件真的装上了」的证据。

客户端半身带三个启动信标（`file` → `factory` → `apply` / `apply:error:阶段`），每一次冷加载都会
POST 到 `/client-hello` 并记进 `clientBeacons`（最多 30 条）。排查时它的含义很明确：

| `clientBeacons` 里看到的 | 说明 |
| --- | --- |
| 空数组 | 浏览器**没下载**这个客户端文件（启动清单里没有它，或启动清单是旧的） |
| 只有 `file` | 文件下载了，但 `factory` 没跑（模块包装/`id` 不匹配） |
| `file`,`factory`,`apply`,`apply` | 客户端正常挂载 |
| `apply:error:register …` | 挂载到了槽位注册这一步才失败，`detail` 里带原因 |
| `register` + `detail` | 按钮与浮层面板各自落在哪个槽位（`detail` 是槽位名；v2.5.0 起两条都该出现） |
| `portal:missing` | 两个浮层槽位都不可用（宿主版本过旧），面板无法 portal |
| `panel:mount` | 浮层那半个组件已渲染，带当时的视口尺寸 |
| `panel:open` / `panel:close` | 用户点了图标 / 收起面板（由 store 统一上报，不重复） |
| `anchor:fallback` | 按钮 rect 读不到，面板落到视口底部居中的兜底位置 |

`GET /dsh-tsc-max/api/status` 的 `clientModule` 字段回答的是同一个问题的另一半：`inGraph:true`
表示宿主已经把这个包的客户端文件编进了 `window.__DSH_BOOT__`，`entryUrl`/`entryRev` 是浏览器
该去取的地址与版本。**两者对照**就能区分「宿主没编进去」和「浏览器没取/没执行」。

> 实测注意：宿主重载后客户端包的 `rev` 会变，旧 `rev` 的地址直接 404
> （`rev=2bb4964aeb0f` → 404，`rev=7d4876b7cf3a` → 200）。所以改完客户端代码、或重载过宿主之后，
> **必须刷新一次页面**，否则浏览器还拿着旧地址、界面不会更新。


---

## 14. 冷启动竞态：状态接口 404 / 输入框没有入口（v2.2.0 修复）

**症状**：宿主冷启动后，`/dsh-tsc-max/api/status` 一直 404，输入框旁边也没有鲸鱼入口；但日志里明明有
`--- apply() 完成: preStep=true status=false api=false`。

**原因是同一个形态的两次「只问一次」**：插件 apply 的时机早于宿主把服务装好。

| 半边 | 2.1.0 的写法 | 冷启动时的后果 |
| --- | --- | --- |
| 宿主 | `const server = ctx.get('webServer'); if (!server) return` | 那一刻 `webServer` 还没装好 → 直接放弃，永不重试（`logLevel:warn` 下连 debug 日志都看不到） |
| 客户端 | `window.__ModuleLoader__.load(...)` / `ctx.slots.inject(...)` | 加载器或 `slots` 服务还没到 → 抛错被吞进 catch，入口永远不出现 |

2.2.0 改成**等待服务**，而不是探一次就下结论：

```js
// 宿主（lib/index.js）
ctx.inject(['webServer'], (hostCtx) => hostCtx.effect(() => register(hostCtx.webServer), 'dsh-tsc-max: routes'))

// 客户端（lib/client.js）
ctx.inject(['slots'], (inner) => inner.effect(() => mountSeat(inner.slots), 'dsh-tsc-max: 输入框入口'))
```

`ctx.inject` 的语义是「服务可用时跑这段，服务被宿主重新提供时再跑一次」，因此**热重载/服务重建后
路由与入口会自愈**，不需要再刷新。配套加固：

- 客户端文件本身也要等：`window.__ModuleLoader__` 没就绪时每 100 ms 重试，最多 10 s，失败留
  `loader-missing` 信标与一条 `console.error`，绝不抛错；
- 右侧槽位不可用时退回同一行的左侧槽位 `conversation.input.left`；
- 路由真没挂上时日志是 `warn`，不再是静默的 `debug`；
- `health.routes.status/api` 如实反映「现在能不能用」，别拿早先的成功记录当现状。

**改完代码怎么生效**：`~/.dsh/tsc-max/rules.json` 的改动按文件时间热加载；但插件**代码**改动
不会因为保存文件就重载（`apply()` 日志不会新增）。可靠做法是在插件管理里把这个 bundle 关一下再开
（`set_bundle:false → true`）—— 那会重新 `apply()`。浏览器那一半必须**刷新页面**才会取到新的
`entryRev`（旧的 rev 直接 404）。

**排查顺序**（自检表）：

| 现象 | 结论 |
| --- | --- |
| 日志里没有新的 `--- apply() entered` | 宿主没重载插件：去插件管理关一下再开 |
| `health.routes` 有 false | `webServer` 还没就绪：看日志里是否紧跟着「路由已注册」；若一直没有，说明宿主没装 `webServer` |
| `clientModule.inGraph:false` | 启动清单里没有这个包的客户端文件：检查 `dsh.client` 与 `exports["./client"]` |
| `clientBeacons` 为空 | 页面没下载新代码：刷新页面（旧 rev 已失效） |
| 只有 `file` | 下载到了但 `factory` 没跑：`id` 与包名不一致 |
| `apply:error:register …` | 槽位注册失败，`detail` 带原因 |

---

## 15. 面板被 composer 裁掉：按钮在、文字不显示（v2.5.0 修复，图标 v2.6.0 重绘）

**症状**：点鲸鱼图标后按钮变亮（`aria-expanded` 变 `true`）、store 里 `open` 也是 `true`，但面板的文字
一个都看不见。

**原因**：`conversation.input.right` 是 composer **内部**的插槽。宿主 slot 目录对该槽位写得很直白：
"fixed overlays must portal to the document body because the docked composer contains them"。
composer 有自己的 `overflow` 与层叠上下文，挂在它里面的 `position: fixed` 节点照样被裁掉 ——
所以这不是 z-index 或配色问题，是挂错了地方。

**修复**：按钮与面板拆成两处注册，共用一个模块级 store：

| 半边 | 槽位 | 说明 |
| --- | --- | --- |
| 按钮 | `conversation.input.right`（兜底 `conversation.input.left`） | 留在输入框里，位置符合直觉 |
| 面板 | `shell.overlay`（兜底 `conversation.input.overlay`） | 框架级浮层，"above every column and outside their scroll containers"；该层默认 **click-through**，条目自己 opt-in 指针事件（面板 CSS 里的 `pointer-events: auto`） |

store 只存 `{ open, owner, rect, triggerEl, loaded }`；`usePanelStore()` **每次渲染直读 store**，
订阅只用来触发重渲染 —— 两处注册之间晚一帧就是「点了没反应」。
锚点由纯函数 `resolvePanelAnchor` 决定，优先级：拖拽存过的位置 > 按钮上方（放不下翻到下方）> 视口底部居中
（后者会留一条 `anchor:fallback` 信标）。

**降级链**：`shell.overlay` → `conversation.input.overlay` → 两处都不可用则 `portal:missing`。
到最末一级时按钮仍在、点击仍会翻转 store，但屏幕上不会有面板 —— 信标如实说明是宿主版本缺槽位。

**图标（2.7.0）**：鲸鱼不再借用外部头像路径（那条轮廓在 18px 下只剩「圆球 + 细尾刺」），改为 24×24
手绘几何，分两档自适应：≤19px 只画身体（Ø2.4 眼洞）+ 尾鳍，≥20px 再加下颌线与腹鳍。
全部 `currentColor` 填充、`fill-rule: evenodd` 挖洞，颜色与缩放交给宿主主题；
**实机尺寸（v3.3.0）**：输入框里 22px（detail 档）落在 32×32 命中区内、与 chips 间距 8px；
设置页侧栏那枚仍用宿主给的 16px（compact 档），放大反而会撑破导航行。
完整设计说明（网格、比例、图层、两档变体、状态色、验收清单）见 [docs/icon-design.md](docs/icon-design.md)，
配图 `docs/icon/*.png` 由 `scripts/preview/` 从同一份几何渲染。
`node --test` 直接断言路径、子路径数、变体阈值，以及 **`lib/client.js` 内联副本与 `lib/whale.js` 的逐条一致性**
（client 走 ModuleLoader 没有 ESM import，只能内联，靠这条断言防漂移）。

## 16. 一键优化的四个状态（v3.2.0）

按钮只有一枚鲸鱼，状态全在「它旁边多出什么」上：

| 状态 | 触发 | 界面 | 数据行为 |
| --- | --- | --- | --- |
| 空 | `draft.trim() === ''` | **不渲染**（不是灰按钮，也不占位） | 不发请求 |
| 优化中 | 点击 | 鲸鱼转主题色轻微起伏、`disabled`，旁边「优化中…」 | 只发一次：`busyRef` 同步闸门 + `runRef` 令牌 |
| 成功 | 返回文本且与原文不同 | 写回输入框，出现「对比原文」「还原」 | 记住 `{ before, after }`；提示 8s 后消失，两个按钮保留 |
| 失败 | 4xx/5xx/超时/空文本/回填失败 | 失败 chip（9s），鲸鱼转红，标题「优化失败，点一下重试」 | **绝不改动草稿**，可再点重试 |

- **对比**：在输入框里把草稿切成原文、再切回优化稿（不弹浮层——composer 会裁切固定层，v2.5.0 踩过）。
- **还原**：写回原文、收起两个按钮，这一轮优化作废。
- **过期响应丢弃**：优化中用户改了草稿或点了还原，`runRef` 作废旧响应；回包时再校验 `textRef.current === before`，不一致就丢弃并提示「草稿已改动，本次结果已丢弃」。
- **服务端幂等**：每次点击带 `requestId`（`crypto.randomUUID()`，兜底 `opt-<时间>-<随机>`），同 id 60s 内复用同一份结果，双击/重发不会付两次钱。

排错判据：

| 现象 | 说明 |
| --- | --- |
| 有字但鲸鱼不出现 | `useInput` 没拿到草稿 → 按 §14 的槽位判据查；槽位在而图标不在，就是客户端半身没加载（换版本号/硬刷新） |
| 点了没反应、也没有 chip | 宿主没给 `inputActions`，控制台有 `beacon` 报错 |
| 一直「优化中…」 | 宿主 `llm` 没配 provider/model，或 provider 不在已授权列表；服务端超时后回 504 |
| 完成后文字没变 | 模型返回与原文相同（提示「已经是最佳表述」），或 `setDraft` 被宿主拒绝 |
