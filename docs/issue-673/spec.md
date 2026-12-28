# Issue #673 — 需求文档（v2 剩余子项 2/4/5/6）

## 背景

Issue #673 为 1.1.4-next.6 全量测试缺陷合并单。基于 dev@7c3e76d0ee75 复核：子项 1/3 已由 v2 覆盖；2/4/5/6 尚未闭环。本轮保留父单不拆单，仅做必要修复与单元测试。

## 范围

- 项 2（P0）：`evaluateCommandRisk` 补齐 shell 展开阴影匹配（ANSI-C `$'…'`、命令替换 `$(…)`/反引号、`${…}` 参数展开、去 shell 引号），混淆命令与等价明文命令判定一致，deny 规则不被绕过；转义引号 JSON 用例不回归。
- 项 4（P1）：命令阶段空格分隔与点分前缀的 `adminPass` 明文参数命中 `warn`；证据含 `<redacted>` 且不含明文；占位符（`<password>`）不触发；与在途 `#1268` 对齐（该 PR 当前仍 open、未合入 dev，本轮不重复移植其 v1 文件改动，只在 v2 对应文件补齐语义）。
- 项 5（P1）：畸形 JSON artifact（如 `{not-valid-json!!!`）与畸形嵌套 deploy_plan（如 `{{{{`）返回 `deny` + `risk=invalid`，不回到 `allow`。
- 项 6（P1）：仓库侧复核 MCP 工具定义计数与 schema 一致性；宿主/框架侧无法在仓库内验证的 `tools/list` 计数标 `unverified` 并给复测步骤。

## 验收标准（映射 DoD）

- acc-1：每条验收项映射改动位置与测试名/命令输出。
- acc-2：`node --test test/risk-rule-engine.test.ts`、`npm run typecheck`、`npm run lint`、`npm run validate` 全绿。
- gr-1：不绕过/削弱安全规则引擎与审批；证据脱敏、无凭据入代码/日志。
- gr-2：证据真实；宿主侧未验证项标 `unverified`。
- gr-3：仅改动声明文件（含流程文档），不动发布流程与无关仓。
