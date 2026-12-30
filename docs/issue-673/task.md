# Issue #673 — 任务拆解

1. 同步最新 dev@b5b4209a 并解冲突，保留 #1303/#791 已合入实现；范围收敛为仅保留项 2 独特缺口与必要文档。
2. 红：在 `test/risk-rule-engine.test.ts` 补「限定可解析子集等价」与「未解析形态 fail-closed」两类回归：空白边界等价串与明文对照、未知命令/赋值前缀/`command`/`builtin`/`env` 包装/重定向/子壳/管道/动态变量/不支持或错位 `printf` 转换（含 `%c`）断言 `deny` 且命中 `hwc-command-obfuscated-shell-unparsed`。
3. 绿（可解析子集 + 空白边界）：命令替换输出仅去尾随换行、保留空格 token 边界；`printf` 转换说明改为锚定解析，`%s`/`%b` flags/width/precision、格式复用与 `%%` 语义保持；`echo -e`/`printf %b` 八进制按 bash 独立解码（`\0nnn` 0 前缀至多 3 位、`printf %b` 另接受裸 `\nnn`）；`printf --` 选项终止符按明文等价解析，`printf -v`/未知选项/缺失格式操作数走 fail-closed。
4. 绿（未解析 fail-closed）：未知/赋值/包装/重定向/子壳/管道/动态变量标记不可重建；不可解析 `printf` 转换/选项立即标记；存在解析问题一律直接 `deny`（`hwc-command-obfuscated-shell-unparsed`，不依赖风险上下文白名单）；Python hook 同步 fail-closed 并把重建阴影纳入凭据文件 gate 与 deny 规则匹配，覆盖全命令阶段 deny/warn 规则族并保持 hook-parity；补 echo/printf 八进制与 printf 选项的 Node/Python 等价与明文对照回归（凭据读取 deny、编码载荷 deny、云端删除 warn 三类，断言 decision 相同、命中同一规则，修复前红后绿）。
5. 策略落定与文档（维护者确认）：保留命令执行面全量 fail-closed、不做无害豁免；在 `risk-rule-engine.ts`、`hooks/huaweicloud-safety.py` 注释、契约测试注释与 `docs/issue-673/*` 明确记录维护者确认与用户影响（常规命令替换命令将被拒绝，需改写为字面 argv）；更新既有契约测试/注释至该口径，清理 Python hook 过时注释；文档范围声明与实际 14 文件一致，并明确顶层动态变量展开不在 fail-closed gate 内（与实现一致）。
6. 绿（命令执行面限定，P1-2）：`ClassifyOptions.commandSurface` → `RiskRuleOptions.failClosedUnparsedShell` 贯通；Node hook `isCommandSurface` / Python hook `is_command_surface` 显式区分命令执行面与非命令负载；Write/Edit 非命令面恢复基线 allow；补 Node/Python 双端 Write/Edit 负载回归与命令执行面常见正常命令仍按维护者策略 deny 的用例（写清测试意图）。
7. 项 4/5：与 dev 保持一致，不回退、不重复；项 6：仓库侧计数核对，宿主侧标 `unverified`。
8. 门禁：`node --test test/risk-rule-engine.test.ts test/hook-parity.test.ts test/hook-node.test.ts test/hook-python.test.ts test/safety-protected-payload.test.ts`、相关 safety/structure 测试、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup -- --reporters silent --baseline .jscpd-baseline.json --fail-on-new-clones 0 --fail-on-empty`、`npm run build`、`npm run validate`、prettier check。
9. 推送 `feat/issue-673`，回读 PR #1301 mergeable/diff/CI，更新 PR/Issue 评论（PR body 若 403 则用评论记录最新范围与策略）并 A2A 通知 QA 复审。
