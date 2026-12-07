# v3.0.0 契约：一键优化 + 设置页

这份文档只讲**对外契约**——宿主、客户端、脚本各自看到什么。设计理由见 `README.md` §0，
几何与图标见 `docs/icon-design.md`。

## 1. 宿主路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/dsh-tsc-max/api/status` | 状态、注入统计、优化统计、`health.routes` |
| `GET` | `/dsh-tsc-max/api/config` | 归一化后的完整配置 + 覆盖层原文 + `writable` |
| `PATCH`/`POST`/`PUT` | `/dsh-tsc-max/api/config` | 写入白名单字段，返回新配置 |
| `DELETE` | `/dsh-tsc-max/api/config` | 清除覆盖层，回到 patch 值 |
| `POST` | `/dsh-tsc-max/api/optimize` | 一键优化：`{ text, mode? }` → `{ ok, text, ... }` |
| `GET` | `/dsh-tsc-max/api/rules` | 规则文档 + 校验结果 |
| `PUT` | `/dsh-tsc-max/api/rules` | 保存规则（`{ text }` 或规则对象） |
| `POST` | `/dsh-tsc-max/api/rules/toggle` | 启停单条规则 `{ id, enabled }` |
| `POST` | `/dsh-tsc-max/api/client-hello` | 客户端信标（每次冷加载一条） |

### 1.1 `POST /api/optimize`

请求：

```json
{ "text": "帮我把这个需求写清楚", "mode": "polish" }
```

`mode` 省略时用配置里的 `optimize.mode`；未知值同样回落到配置值。

成功（200）：

```json
{
  "ok": true,
  "text": "请把该需求改写为……",
  "mode": "polish",
  "model": { "provider": "deepseek-account", "model": "deepseek-flash", "source": "session" },
  "chars": { "before": 11, "after": 24 },
  "elapsedMs": 1830
}
```

失败一律 `{ ok: false, code, error }`，HTTP 状态取自 `error.status`：

| code | status | 什么时候 | 用户能看到什么 |
| --- | --- | --- | --- |
| `NOT_CONFIGURED` | 503 | 插件没拿到 `llm` 服务 | 优化器未装配 |
| `BAD_BODY` / `BAD_JSON` | 400 | 请求体超限或不是 JSON | 请求体错误 |
| `DISABLED` | 409 | 总开关关闭 | 已在设置里关闭 |
| `EMPTY_TEXT` | 400 | 草稿只有空白 | 没有可优化的内容 |
| `TOO_LONG` | 413 | 草稿超过 `optimize.maxChars` | 草稿 N 字，超过上限 M 字 |
| `NO_LLM_SERVICE` | 503 | 宿主没有 `llm.stream()` | 暂时无法优化 |
| `NO_MODEL` | 409 | 无会话默认模型且未配置覆盖 | 无法确定用哪个模型 |
| `EMPTY_RESULT` | 502 | 模型返回空内容 | 模型没有返回可用内容 |
| `GENERATION_FAILED` | 502 | 上游异常 | 上游原文错误信息 |
| `REASONING_LEAK` | 502 | 两次都只返回思考过程 | 本次结果已丢弃，请重试 |
| `TIMEOUT` | 504 | 超过 `optimize.timeoutMs` | 优化超时（Nms） |
| `ABORTED` | 499 | 用户关页面/关会话 | 优化已取消 |

**不会**发生的事：不自动提交消息、不写会话日志、不改历史、不改 system prompt。

### 1.2 答案标记与「思考泄漏」防护

系统提示要求模型把结果放在 `<<<PROMPT>>>` 与 `<<<END>>>` 之间。第一次真机调用时
deepseek-flash 把整段推理当成了答案（16 字草稿回了 464 字，前半段是 “The user wants me to…”）。
现在的处理顺序是：

1. 有标记 → 只取标记之间的内容，标记外的推理直接丢弃；
2. 没标记 → 删掉明显的自述行（`The user / I should / Note / Output / Let me …`）；
3. 仍然可疑（≥2 行自述，或没标记且长度超过 `max(400, 草稿×5)`）→ 用 `temperature: 0` +
   更严格的系统提示**重试一次**；
4. 重试仍泄漏 → `REASONING_LEAK`，宁可失败也不把推理写进输入框。


## 2. 客户端槽位契约

### 2.1 `conversation.input.right`（兜底 `conversation.input.left`）

宿主给组件的 props：

| prop | 形状 | 用途 |
| --- | --- | --- |
| `useInput` | `(selector) => value` | 订阅草稿：`useInput((s) => s.draft)`，草稿一变按钮就重渲染 |
| `inputActions` | `{ setDraft(text), persistDraft() }` | 回填；缺 `setDraft` 时按钮明确报错 |

- 空草稿 → `disabled`，`title` 为「先写点什么，鲸鱼才能帮你优化」；有内容才可点。
- 点击 → `POST /api/optimize` → `setDraft(优化后文本)` + `persistDraft()`。
- 模型返回与原文一致 → 不写回，chip 显示「模型认为已经是最佳表述」。
- 成功后 8 秒内提供「还原」chip。
- 忙时 `aria-busy` + `disabled`，重复点击不会并发请求。

### 2.2 `settings.section`

`{ id: 'dsh-tsc-max', order: 16, label: 'dsh-TSC-MAX' }`，组件无 props 依赖，自己拉
`/api/config`、`/api/status`、`/api/rules`。区块内容见 README §0.4。

## 3. 设置页可写字段（白名单）

`enabled`、`logLevel`、`dedupe`、`maxAppendedChars`、`maxRulesPerSubmit`，以及
`optimize.{mode,maxChars,maxTokens,temperature,timeoutMs,model}`。

不在白名单里的字段（如 `rulesPath`、`projectRulesName`、`statusRoute`）**静默丢弃**——
服务器不接受、也不会写进 `config.json`。

## 4. 手工验证

```bash
# 版本与挂载状态
curl -s http://127.0.0.1:<port>/dsh-tsc-max/api/status | jq '.version, .health'

# 优化一次（会真的调用模型）
curl -s -X POST http://127.0.0.1:<port>/dsh-tsc-max/api/optimize \
  -H 'content-type: application/json' \
  -d '{"text":"帮我把这句话写清楚"}' | jq '.ok, .text'

# 看/改覆盖层
curl -s http://127.0.0.1:<port>/dsh-tsc-max/api/config | jq '.config.optimize'
curl -s -X PATCH http://127.0.0.1:<port>/dsh-tsc-max/api/config \
  -H 'content-type: application/json' -d '{"optimize":{"mode":"tighten"}}' | jq '.config.optimize.mode'
curl -s -X DELETE http://127.0.0.1:<port>/dsh-tsc-max/api/config | jq '.overrides'
```

设置页是客户端渲染，只能用浏览器看：**设置 → 插件 → dsh-TSC-MAX**。

## v3.1.0 / v3.2.0 变更（在 v3.0.0 契约之上）

| 版本 | 变更 | 影响面 |
| --- | --- | --- |
| v3.1.0 | 设置页改成 DSH 原生同构骨架；新增 `settings.section.icon`（id 同 `dsh-tsc-max`）；section 名改为「提示词增强」 | 纯 UI |
| v3.2.0 | 空草稿**不渲染**（原为 disabled）；四态机 idle/busy/done/error；成功后可「对比原文 / 还原」；过期响应丢弃；`POST /optimize` 接受 `requestId`（60s 内幂等） | UI + 服务端 |

`POST /dsh-tsc-max/api/optimize` 请求体：

```jsonc
{
  "text": "原始草稿",          // 必填，trim 后不能为空
  "mode": "polish",            // 可选，缺省走配置
  "requestId": "uuid"          // 可选，8–80 字符；同 id 60s 内复用同一份结果
}
```

错误码沿用原来那张表（`EMPTY_TEXT` / `TOO_LONG` / `DISABLED` / `TIMEOUT` / `NOT_CONFIGURED` …），
新增语义只有一条：**同 `requestId` 的重复请求直接复用首次结果**，不再重复计费。
