# Issue #1243 — 任务拆解（task）

> 基线分支：`dev` · 开发分支：`feat/issue-1243` · 目标文件：`plugins/huaweicloud-core/src/setup-cli.mjs`

## T1 结构化状态模型（新模块）

- [x] 新增 `plugins/huaweicloud-core/src/status-model.mjs`
- [x] `ENTRY_STATE` / `AGENT_STATE` / `AGENT_STATE_ORDER` 常量
- [x] `artifact` / `info` / `note` / `skippedCapability` 条目工厂
- [x] `agentState`：核心条目优先，可选 `missing` 仍算 partial，可选 `skipped` → installed-optional
- [x] `summarizeAgents` / `sortByAgentState` / `renderEntry`
- [x] `skipReason` / `skipDetailSuffix` / `doctorSkipText`

## T2 `setup-cli.mjs` 接线

- [x] 导入模型；新增 `countInstalledSkills()`、`OPENCODE_SAFETY_GATE_MIN_VERSION`
- [x] `detectOpenCodeVersion()` 返回完整版本串并缓存，`detectOpenCodeMajor()` 复用
- [x] 10 个 agent 状态函数改为返回条目（文案、颜色、顺序保持不变）
- [x] `cmdStatus()` 去掉 `console.log` 劫持与 `/Installed/`、`/Not installed|not found/i` 正则
- [x] `cmdStatus()` 摘要新增「已安装（可选能力未启用）」
- [x] `opencodeSafetyGateStatus()`：低于/无法确认门槛 → skipped；达标且 payload 存在 → 查落盘；否则无条目
- [x] `cmdDoctor()`：`[SKIP]` 行 + `skip` 计数 + 结果行

## T3 测试

- [x] 新增 `test/issue-1243-install-status.test.mjs`：模型单测（归类 6 例 + 文案 + 排序/摘要）
- [x] e2e：OpenCode 1.19.2 / 2.0.0 / 缺 MCP Server / 全缺 四类 `status` 场景
- [x] e2e：`doctor` 跳过项 `[SKIP]`（不计 FAIL）与真实缺失 `[FAIL]`
- [x] 更新 `test/structure.test.mjs` 的 `stateOrder` / 摘要断言

## T4 收尾

- [x] `npm test` / `npm run lint` / `npm run validate` / `npm run format:check`
- [x] 五轴自审查（正确性 / 安全 / 性能 / 可维护性 / 测试）
- [x] 提交、推送、建 PR、Issue 评论、A2A 通知 QA

## 验证命令

```bash
node --test test/issue-1243-install-status.test.mjs   # 本次改动用例
npm test                                              # 全量回归
npm run lint && npm run validate
```

## 手工验证（模拟 OpenCode 1.19.2）

```bash
HOME=$(mktemp -d) && mkdir -p "$HOME/.config/opencode/huaweicloud-plugins/src" \
  "$HOME/.config/opencode/huaweicloud-plugins/safety" "$HOME/.config/opencode/skills/huaweicloud-core"
printf '#!/bin/sh\necho 1.19.2\n' > /tmp/fake-opencode && chmod +x /tmp/fake-opencode
PATH="/tmp:$PATH" HOME="$HOME" node plugins/huaweicloud-core/src/setup-cli.mjs status --target opencode
```

预期：摘要为「已安装（可选能力未启用）: OpenCode」，详情行含最低版本 `>= 2.0.0` 与升级建议。
