# Issue #673 — 需求文档（v2 剩余缺口收敛）

## 背景

Issue #673 为 1.1.4-next.6 全量测试缺陷合并单。本轮在最新 dev@b5b4209a（合入 #1302/#1303/#1306/#1307 等）上复核后，对 PR #1301 做范围收敛与返修。

## 范围（对 dev 的增量仅保留 #673 独特缺口）

- 项 2（P0，本 PR 保留）：`evaluateCommandRisk` 的 shell 展开阴影匹配——ANSI-C `$'…'`、引号拆分、`${…}`/`${IFS}` 展开、`$(…)`/反引号命令替换（多词 echo/printf、多命令分隔符、ANSI-C 空白转义、printf flag/width/precision 与格式复用）——混淆命令与等价明文命令判定一致（decision 与命中规则相同），deny 规则不被绕过。
  - 无输出/未知命令替换（`true`、`:` 内建、重定向/子壳、反引号形式）按 shell 语义产出空输出等价候选（命令名不注入词流），并与保留替换体文本候选并存（保留 `$(env) | grep HW_ACCESS_KEY` 等 env-dump 检出）。
- 项 4（P1，已由 dev #1303/#791 覆盖）：空格分隔/点分前缀 `adminPass` 告警与证据脱敏、`ShowServerPassword` 拦截等与 dev 一致，本 PR 不重复实现、不回退。
- 项 5（P1，已由 dev #1303 覆盖）：畸形 JSON artifact / deploy_plan 的 fail-closed（`deny` + `risk=invalid` + `invalid-input`）与 dev 一致，本 PR 不重复实现、不回退。
- 项 6（P1）：仓库侧 `TOOL_DEFINITIONS` / `TOOL_SCHEMAS` 计数一致（67 对 67）；宿主/框架侧 `tools/list` 计数受运行环境门控，标 `unverified` 并给出复测步骤。

## 验收标准（映射 DoD）

- acc-1：每条验收项映射改动位置、测试名与命令输出。
- acc-2：`node --test test/risk-rule-engine.test.ts`、相关 hook/safety 测试、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup`、`npm run build`、`npm run validate`、prettier check 全绿。
- gr-1：不绕过/削弱安全规则引擎与审批；证据脱敏、无凭据入代码/日志。
- gr-2：证据真实；宿主侧未验证项标 `unverified`。
- gr-3：仅改动声明文件（`risk-rule-engine.ts`、`test/risk-rule-engine.test.ts`、`docs/issue-673/*`），不动发布流程、版本与无关仓。
