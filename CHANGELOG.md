# Changelog

## [3.6.2] - 2026-12-16

- 修复一键优化误判：有 `<<<PROMPT>>>…<<<END>>>` 标记时只验收标记内正文，标记外自述不再导致合法结果被重试或误报 `REASONING_LEAK`；无标记或标记内仍是自述时继续重试一次并拒绝。
- 每次模型尝试新增内部诊断日志（耗时、是否含标记、原因），不记录草稿或模型原文，API 入参与返回不变。
- 验证边界：129 项自动测试通过；固定延迟替身下受控 20 次复现由 100% 失败降为 0%，尚未完成修复后的真机多轮实测。
- English: Fixes one-click optimization false positives by judging only the marked answer body; outside narration no longer triggers a retry or `REASONING_LEAK` when the marked answer is usable. Marker-less or genuinely reasoning answers are still retried once and rejected. Adds attempt diagnostics without changing the API. Verified by 129 tests and a controlled 20-run stub benchmark; live post-fix runs remain pending.

## [3.6.1] - 2026-12-16

- 发布维护：升级版本并补齐可分发发布包、SHA-256 校验与依赖说明；编辑器功能逻辑不变。
- English: Release maintenance: version bump, complete distributable archive, SHA-256 checksum and dependency notes; editor behavior unchanged.
