# Issue #1243 — 实现方案（plan）

## 设计原则

1. **单一数据源**：状态函数产出条目，`status` 渲染与归类都吃同一份条目，取消「打印 → 正则回读」。
2. **纯函数下沉**：归类、排序、摘要、跳过文案放进 `status-model.mjs`（无 fs / 无 process），可直接单测。
3. **展示层零回归**：既有行的排版、颜色、缩进逐字保留；`note` 条目承载整行文案（如 `Codex CLI not found.`）。
4. **不触碰安装行为**：仅改 `status` / `doctor` 的归类与提示，安装 / 更新 / 卸载逻辑一行不动。

## 新增模块：`plugins/huaweicloud-core/src/status-model.mjs`

```
ENTRY_STATE   { installed, missing, skipped, info }
AGENT_STATE   { installed, installed-optional, partial, not, unknown }
AGENT_STATE_ORDER  installed:0, installed-optional:1, partial:2, unknown:3, not:4

artifact(label, ok, {installedText, missingText})   核心条目（required: true）
info(label, text)                                  仅渲染条目（info）
note(text, {state})                                整行条目（label 为 null，参与归类）
skippedCapability({label, agentLabel, minVersion, currentVersion, enableHint})  可选跳过条目

agentState(entries)          → AGENT_STATE
sortByAgentState(results)    → 稳定分组排序
summarizeAgents(results)     → 摘要片段数组（中语文案）
renderEntry(entry)           → 单行渲染（含 ANSI）
skipReason(entry) / skipDetailSuffix(entry) / doctorSkipText(entry)
```

归类优先级：`required` 条目决定 `installed / partial / not`；核心全部就绪后才看可选条目——
可选 `missing`（已声明却缺失）仍算 `partial`，可选 `skipped`（版本门槛主动跳过）才算 `installed-optional`。

## `setup-cli.mjs` 改造点

1. **导入模型**：`import { artifact, info, note, skippedCapability, agentState, ... } from './status-model.mjs'`。
2. **10 个 agent 状态函数由「打印」改为「返回条目」**：
   `opencodeStatus` / `codeartsStatus` / `codeartsWorkStatus` / `workbuddyStatus` / `dshStatus` /
   `officeaceStatus` / `hermesStatus` / `openclawStatus` / `atomcodeStatus` / `codexSectionStatus`
   - 旧的 `\x1b[32mInstalled\x1b[0m / \x1b[31mNot installed\x1b[0m` 二元行 → `artifact(...)`；
   - `X installed`（Skills 计数）→ `artifact('Skills', count > 0, { installedText: `${count} installed` })`；
   - `MCP config: Configured / Not configured / Invalid` 等 → `info(...)`（旧行为即不参与归类）；
   - `Database not found`（OfficeAce）/ `Not found`（Hermes 配置）/ `Codex CLI not found.` 这类
     **旧代码里会命中 `/not found/i`** 的行 → 保持归类语义（`note(..., {state:'missing'})` 或 `artifact(label,false)`）。
3. **新增辅助**：`countInstalledSkills(dir)`、`detectOpenCodeVersion()`（返回完整版本串，`detectOpenCodeMajor()` 复用同一探针并缓存）。
4. **`cmdStatus()` 重写**：
   - 删除 `console.log` 劫持与两条正则；
   - `results = [{name, entries, state: agentState(entries)}]` → 排序 → `summarizeAgents()` → 逐段 `renderEntry()`。
5. **可选能力接线**：`opencodeSafetyGateStatus({ coreInstalled })`
   - 版本无法确认或 < 2.0.0 且核心已存在 → `skippedCapability(...)`（最低版本 `2.0.0`、升级建议）；
   - 版本 >= 2.0.0 且本代码线随包发布 `integrations/opencode/hooks/safety-gate.js` → `artifact(...)` 查落盘；
   - 其余 → `null`（无条目，输出不变）。
6. **`cmdDoctor()`**：
   - 新增 `skip` 计数；
   - 复用同一可选能力判定：`skipped` → 黄色 `[SKIP] Shell safety gate (requires OpenCode >= 2.0.0 …) — <升级建议>`，不累加 `fail`；
   - 结果行：`Results: {pass} pass[, {skip} skip], {warn} warn, {fail} fail`（skip 为 0 时不显示，避免噪声）。

## 常量与门槛

`const OPENCODE_SAFETY_GATE_MIN_VERSION = '2.0.0';` —— 与安装器「OpenCode 不可验证 >= 2.0.0 即跳过 safety gate」
的既有门槛一致；本 issue 不改变该门槛，只把它从「沉默的安装日志」提到「可见的状态说明」。

## 测试方案

新增 `test/issue-1243-install-status.test.mjs`：

- **模型单测**（纯函数）：
  - 全部核心 installed → `installed`；
  - 核心 installed + 可选 skipped → `installed-optional`（旧行为应判 partial 的场景）；
  - 核心缺 1 项 → `partial`；核心全缺 → `not`；空 → `unknown`；
  - 可选 `missing`（已声明未安装）→ 仍 `partial`；
  - 跳过文案含原因 / `>= 2.0.0` / 升级建议；`doctorSkipText` 含门槛与建议；
  - 排序与摘要分组顺序。
- **e2e**（`node:child_process` 起真 CLI，临时 `HOME` + 假 `opencode` 脚本控制版本）：
  1. OpenCode 1.19.2 + 完整产物 → 摘要 `已安装（可选能力未启用）: OpenCode`，且不含 `部分安装`；
  2. 同行含 `Not installed`、`2.0.0`、升级建议；
  3. OpenCode 2.0.0 + 完整产物 → `已安装: OpenCode`，无 `可选能力未启用`、无 `部分安装`；
  4. OpenCode 1.19.2 + 缺 `src/mcp-server.mjs` → `部分安装: OpenCode`；
  5. 全缺 → `未安装: OpenCode`；
  6. `doctor`（1.19.2 + 完整产物）→ 含 `[SKIP]` + `2.0.0` + 升级建议，结果行含 `skip`，无 `[FAIL] Shell safety gate`；
  7. `doctor`（缺 MCP Server）→ `[FAIL] MCP server installed` 仍在。

`test/structure.test.mjs`：更新 `stateOrder` 断言为新的 5 档常量 + 新增 `installed-optional` 摘要断言。

## 风险与对策

| 风险                                | 对策                                                           |
| ----------------------------------- | -------------------------------------------------------------- |
| 10 个状态函数改写导致展示回归       | 逐行照搬旧文案/颜色；e2e 断言完整安装输出；`npm test` 全量回归 |
| 版本探针重复 spawn                  | `detectOpenCodeVersion()` 缓存，`detectOpenCodeMajor()` 复用   |
| 把 dev 线变成「可选能力缺失」误报源 | 门槛达标但本线不发布适配器时不产生条目（见 spec R5）           |
| 核心未安装的 agent 冒出一行跳过说明 | 仅当该 agent 核心已存在才输出可选条目                          |
