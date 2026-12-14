# Sandbox deploy_check 结构化结论设计（Issue #888）

`huaweicloud_sandbox_deploy_check` 在既有返回字段（`complete`/`score`/`nextStep`/`missingSteps`/`remediation`）之上**新增**结构化结论，供下游编排（#887 sre finalize、#889 发布编排）与人工查阅。字段语义的权威说明在
`plugins/huaweicloud-core/skills/huawei-sandbox/references/deploy-check.md`，本文记录设计取舍。

## 输出 Schema（新增字段）

```json
{
  "status": "pass",
  "checks": {
    "nginx": { "ok": true, "detail": "(port 8080, HTTP 200)" },
    "devbridge": { "ok": true, "detail": "devbridge_tunnel pass" },
    "url": { "ok": true, "detail": "(https://<id>-8080.devbridge-s2.hwtunnel.com -> 200)" },
    "fingerprint": { "ok": true, "detail": "skipped (SSR proxy)" }
  },
  "publicUrl": "https://<id>-8080.devbridge-s2.hwtunnel.com",
  "summary": "Deployment complete: nginx serving, DevBridge tunnel active, tunnel URL accessible, fingerprint skipped."
}
```

## 字段定义

| 字段                 | 类型                | 说明                                                                                              |
| -------------------- | ------------------- | ------------------------------------------------------------------------------------------------- |
| `status`             | `"pass"` / `"fail"` | **权威结论**：`VERDICT:COMPLETE` + 无 FAIL 检查项 + 结构化检查全部 ok + 无 parseWarning 才为 pass |
| `checks.nginx`       | `{ok, detail}`      | 映射 `nginx_serving`                                                                              |
| `checks.devbridge`   | `{ok, detail}`      | 映射 `devbridge_tunnel`                                                                           |
| `checks.url`         | `{ok, detail}`      | 映射 `tunnel_url_accessible`                                                                      |
| `checks.fingerprint` | `{ok, detail}`      | 映射 `content_verified`；SKIP 记为 ok；SSR proxy → `ok:true, detail:"skipped (SSR proxy)"`        |
| `publicUrl`          | `string \| null`    | 仅在 `checks.url.ok === true` 时给出隧道地址，否则 `null`（禁止伪造、禁止把不可达 URL 外泄）      |
| `summary`            | `string`            | 由结构化检查动态生成：pass 列通过项（skip 显示 `fingerprint skipped`），fail 列失败原始检查项     |

### 为什么不直接复用 `complete`

`complete` 只来自 `VERDICT`，输出被截断或解析失败时仍可能为 `true`，与检查项矛盾。`status` 增加一致性约束：
任一原始检查项 FAIL、任一结构化检查 `ok:false`、或触发 `parseWarning` 时一律降级为 `fail`，且
`nextStep` 不再回 `complete`（改为 `review_raw_output`）。下游（#887 finalize）以 `status` 为门禁字段，
`complete` 保留原语义供旧消费方兼容。

### 隧道 URL 归属

`devbridge list` 会同时列出绑定到其他端口的隧道，旧实现取首行 id 拼接 `https://<id>-<port>...`，可能给出不可达地址。
现在检查脚本枚举已知 tunnel id，逐个按当前端口探测（`probe_tunnel` 同时排除迁移占位页），命中才输出 `TUNNEL_URL:`；
解析侧再以 `checks.url.ok` 二次把关，`publicUrl` 只在该检查通过时非空。

### fail 摘要完整性

fail 摘要列出**所有**失败原始检查（含 `output_dir` / `qr_code` 这类无结构化键的检查），缺失的结构化检查以
`<key> (check not reported)` 形式补列；整段不可解析时退化为 `unparsed check output`，不再出现 `unknown checks` 空清单。

## 向后兼容

- `complete`、`score`、`nextStep`、`missingSteps`、`remediation` 字段保持不变（唯一例外：`parseWarning` 时 `nextStep` 不再误报 `complete`）。
- 原始 `checks` 键（`nginx_serving` 等）保留，新增 `nginx`/`devbridge`/`url`/`fingerprint` 键共存于同一对象。
- `publicUrl` 未建立隧道时由 `undefined` 收敛为 `null`。

## 实现范围

- `plugins/huaweicloud-core/src/sandbox/session-manager.mjs` — `deployCheck` 透传 `frameworkType`；检查脚本按端口探测隧道；`parseDeployCheckOutput` 组装结构化结论（`SUMMARY_CHECK_MAP` 提升到模块级，避免每次调用重建）。
- `plugins/huaweicloud-core/src/tools.mjs` — 工具描述只保留字段清单并指向 skill 参考文件，不再与 SKILL.md 重复长文。
- `plugins/huaweicloud-core/skills/huawei-sandbox/SKILL.md` + `references/deploy-check.md` — SKILL.md 保留调用示例与路由引用，细节移入 references。
- `test/session-manager.test.mjs` — pass/fail/publicUrl/SSR skip/非 SSR skip/output_dir 与 qr_code 失败/不可解析输出/VERDICT 矛盾/tools handler 端到端。
- `test/structure.test.mjs` — 守卫 SKILL.md→reference 路由、字段文档、`publicUrl` 门禁与 `SUMMARY_CHECK_MAP` 模块级约束。

## 任务拆解

- [x] 需求文档（本文件）与方案设计
- [x] TDD：`test/session-manager.test.mjs` 新增结构化结论断言（RED）
- [x] `session-manager.mjs` 实现 `status`/`checks`/`publicUrl`/`summary`，并按端口探测隧道 URL（GREEN）
- [x] `tools.mjs` 工具描述更新（去除与 SKILL.md 的同义重复）
- [x] `huawei-sandbox` SKILL.md 精简 + `references/deploy-check.md` 字段契约
- [x] `test/structure.test.mjs` 守卫与用例
- [x] `npm test` / `npm run lint` / `npm run validate` 全绿

## 验证

- `npm test`：711/711 通过（含 9 个 #888 用例与 1 个结构守卫）
- `npm run lint`：ESLint 0 error（2 个既有 import 循环 warning，与改动无关）；markdownlint 对本次改动文件 0 issue
- `npm run validate`：通过（29 skills，KooCLI 7.2.12 配对）
- 注：`test/proxy-agent.test.mjs` 依赖 `undici`，未安装 `node_modules` 时该文件用例会失败；安装依赖后全量 711/711 通过，与本次改动无关。
