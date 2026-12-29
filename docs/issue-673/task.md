# Issue #673 — 任务拆解

1. 同步最新 dev@b5b4209a 并解冲突，保留 #1303/#791 已合入实现；范围收敛为仅保留项 2 独特缺口与必要文档。
2. 红：在 `test/risk-rule-engine.test.ts` 补「限定可解析子集等价」与「未解析形态 fail-closed」两类回归：空白边界等价串与明文对照、未知命令/赋值前缀/`command`/`builtin`/`env` 包装/重定向/子壳/管道/动态变量/不支持或错位 `printf` 转换（含 `%c`）断言 `deny` 且命中 `hwc-command-obfuscated-shell-unparsed`。
3. 绿（可解析子集 + 空白边界）：命令替换输出仅去尾随换行、保留空格 token 边界；`printf` 转换说明改为锚定解析，`%s`/`%b` flags/width/precision、格式复用与 `%%` 语义保持。
4. 绿（未解析 fail-closed）：未知/赋值/包装/重定向/子壳/管道/动态变量标记不可重建；不可解析 `printf` 转换立即标记；存在解析问题一律直接 `deny`（`hwc-command-obfuscated-shell-unparsed`，不依赖风险上下文白名单）；Python hook 同步 fail-closed，覆盖全命令阶段 deny/warn 规则族并保持 hook-parity。
5. 项 4/5：与 dev 保持一致，不回退、不重复；项 6：仓库侧计数核对，宿主侧标 `unverified`。
6. 门禁：`node --test test/risk-rule-engine.test.ts`、相关 hook/safety/structure 测试、`npm run typecheck`、`npm run lint:js`、`npm run lint:dup -- --reporters silent --baseline .jscpd-baseline.json --fail-on-new-clones 0 --fail-on-empty`、`npm run build`、`npm run validate`、prettier check。
7. 推送 `feat/issue-673`，回读 PR #1301 mergeable/diff，更新 PR 评论并 A2A 通知 QA 复审。
