---
name: huawei-cloud-gaussdb-mcp
version: 1
description: Huawei Cloud GaussDB management through the devkit's MCP face (huaweicloud_gaussdb_call). Use when a GaussDB task needs structured tool results, the official mcp_huaweicloud_gaussdb tool surface (instance lifecycle, backups, parameters, slow SQL, monitoring, prepaid orders), or when KooCLI output shape is awkward to parse. NOT for: CLI-first workflows (use huawei-cloud-gaussdb-instance-management), RDS (use huawei-rds), SQL sessions (use huawei-cloud-gaussdb-data-mcp — the data-plane MCP face manages in-database SQL; this face manages cloud resources only).
---

# Huawei Cloud GaussDB (MCP face)

The devkit proxies the official `mcp_huaweicloud_gaussdb` server as a local child process. All calls go through `huaweicloud_gaussdb_call` with `tool` + `toolArgs`; `huaweicloud_gaussdb_list_tools` shows the live surface. Credentials come from the devkit S1 file automatically — never configure AK/SK for this face.

## Tool groups

| Group       | Tools                                                                                                                                                       | Notes                                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Lifecycle   | `list_instances`, `get_instance`, `discover_create_options`, `create_instance`, `delete_instance`, `resize_instance`, `expand_instance`, `restart_instance` | `discover_create_options` first for creation — it live-queries deployment forms, flavors, AZs and returns `recommended_configuration` |
| Backup      | `list_backups`, `create_manual_backup`, `get_backup_policy`, `configure_backup_policy`                                                                      | policy `period` is weekday numbers (`1,3,5`)                                                                                          |
| Parameters  | `get_instance_parameters`, `update_instance_parameters`                                                                                                     | server rejects blind writes; sensitive/restart params need a second call with `confirm: true`                                         |
| Diagnostics | `analyze_slow_sql`, `list_monitoring_metrics`, `query_monitoring_metrics`                                                                                   | monitoring is 3-layer: instance → node → component, each layer discovered first                                                       |
| Jobs        | `get_job`, `wait_job`                                                                                                                                       | every write returns a job or order id; use `wait_job` to a terminal state                                                             |
| Orders      | `get_order`, `pay_order`, `cancel_order`                                                                                                                    | prepaid only; amounts and currency come from `get_order`, never inferred                                                              |

## Consent model (server-side, devkit forwards)

- DANGEROUS tools (`delete_instance`, `pay_order`, `cancel_order`) refuse without `confirm: true`. Pass it **only after the user approved this exact operation and its arguments** — a standing task go-ahead is not consent for a delete or payment.
- `pay_order` requires `expected_amount` and `currency` matching the order exactly; discounted orders are rejected.
- `HUAWEICLOUD_MCP_READ_ONLY` (operator env) blocks every write; the error names it.

## Traps

| Trap                  | Why                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Results are envelopes | Success returns `{ok, tool, forwarded, ...payload}`; the payload keys match the server docs. Read `ok` before the payload. |
| First call is slow    | uvx may fetch the package on first spawn (up to ~30s); later calls are warm.                                               |
| Async ≠ done          | A successful write response means the cloud API accepted the job. Follow with `wait_job`, then `get_instance` to verify.   |
| Region                | Set `HUAWEICLOUD_REGION` (devkit config carries cn-north-4) or the server discovers it from S1.                            |

## Cross-Skill References

- CLI workflows and KooCLI syntax: `huawei-cloud-gaussdb-instance-management` (the same pack family's CLI face).
- In-database SQL, schema browsing, execution plans: `huawei-cloud-gaussdb-data-mcp` (the gaussdb-data pack's data-plane MCP face — operator-owned DAS credentials, not S1).
- IAM permissions per API: see the GaussDB permission reference on support.huaweicloud.com.
