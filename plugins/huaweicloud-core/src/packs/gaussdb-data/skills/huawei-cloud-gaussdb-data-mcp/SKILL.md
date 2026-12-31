---
name: huawei-cloud-gaussdb-data-mcp
version: 1
description: Huawei Cloud GaussDB data-plane SQL through the devkit's MCP face (huaweicloud_gaussdb_data_call) — single-statement SQL over the DAS transport track with three server-side-guarded channels (READ/WRITE/DANGEROUS), schema browsing, execution plans, and user-database guidance. Use when a task needs to query or mutate GaussDB business data (SELECT/DML/DDL), verify Oracle-compatible A/ORA syntax, browse schemas and table columns, or run EXPLAIN plans. NOT for: instance lifecycle/cloud-resource management (use the gaussdb management plane, huawei-cloud-gaussdb-mcp), RDS PostgreSQL/Supabase data planes, or multi-statement scripts (the server executes exactly one statement per call).
---

# Huawei Cloud GaussDB Data (MCP face)

The devkit proxies the official `mcp_server_gaussdb_data` server as a local child process. All calls go through `huaweicloud_gaussdb_data_call` with `tool` + `toolArgs`; `huaweicloud_gaussdb_data_list_tools` shows the live surface. SQL executes over the **DAS transport track** — the Data Admin Service control-plane HTTPS interface, so the database port is never publicly reachable and the MCP runs anywhere with control-plane access (no VPC / EIP needed). Oracle-compatible (A/ORA) syntax — `MERGE INTO`, `DUAL`, `MINUS`, `DECODE`, `NVL`, `varchar2` — is the first-priority scenario, verified on a real A-compatible database.

## Configuration (operator-owned, devkit injects nothing)

The child inherits the MCP server's environment. Required in the operator's env:

| Variable                            | Notes                                                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GAUSSDB_DATA_MCP_CREDENTIALS_FILE` | path to credentials.json (0600): `ak`/`sk` (control-plane), `region` (localized names like `"北京四"` auto-map), `default_instance`, and per-instance entries `{das_connection_id, dbname, schema, user, password}` |
| `GAUSSDB_DATA_MCP_DRIVER`           | set `das` to enable the DAS track                                                                                                                                                                                   |

Posture variables (server defaults in parentheses): `GAUSSDB_DATA_MCP_READ_ONLY` (`true` — blocks WRITE/DANGEROUS), `GAUSSDB_DATA_MCP_ENABLE_DDL` (`false`), `GAUSSDB_DATA_MCP_AUDIT_FILE` (audit JSONL), `GAUSSDB_DATA_MCP_MAX_ROWS` (200). `project_id` needs no configuration (IAM auto-lookup). Multi-instance: several `instances` entries; every execution tool accepts an optional `instance` parameter. credentials.json hot-reloads — editing `dbname` takes effect on the next call.

## Tools (11, three channels)

| Channel   | Tools                                                                                                                                                                                                                | Notes                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| READ      | `gaussdb_execute_sql`, `gaussdb_explain_sql`, `gaussdb_list_schemas`, `gaussdb_list_tables`, `gaussdb_describe_table`, `gaussdb_is_database_connected`, `gaussdb_get_connection_info`, `gaussdb_list_user_databases` | forward immediately; describe includes column comments                                                                                                                        |
| WRITE     | `gaussdb_execute_sql_write` (DML), `gaussdb_register_das_connection`                                                                                                                                                 | blocked by `READ_ONLY=true` (default)                                                                                                                                         |
| DANGEROUS | `gaussdb_execute_sql_dangerous` (DDL)                                                                                                                                                                                | needs `ENABLE_DDL=true` + a confirmation envelope; CREATE/DROP DATABASE responses carry a `verified` field (pg_database re-checked — a DAS "accepted" does not mean executed) |

Exactly one statement per call; multi-statement, UTILITY, and dangerous functions are rejected server-side.

## First-use flow

1. `gaussdb_is_database_connected` — verify reachability.
2. `gaussdb_list_user_databases` — `status=ready` means dbname is already a user database: run SQL directly. `guidance_needed` + non-empty list: pick one and edit `dbname` in credentials.json (hot-reload). No user database: `gaussdb_execute_sql_dangerous("CREATE DATABASE mydb")` (panelKey auto-applied, `verified` confirms).
3. All further operations run in that user database; tables live in its `public` (or custom) schema.

System databases (`postgres`/`template*`) are only for catalog queries and database creation — never create business tables there (pg-database DDL hangs).

## Rate-limit discipline (DAS)

DAS enforces per-connection call-rate protection that manifests as **silent hangs, no 429**, and the DAS console shares the same connection quota. Keep calls low-frequency. **A hung request must never be retried** — wait, or recreate the connection. Self-heal: a stale session auto-`retry_login`s once (needs `user`/`password` in the credentials entry); without a password, re-activate the connection from the DAS console.

## Traps

| Trap                         | Why                                                                                                                                                                                          |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First call is slow           | uvx may fetch the package on first spawn (up to ~30s); later calls are warm.                                                                                                                 |
| Config errors name variables | No credentials file configured → the server's error names `GAUSSDB_DATA_MCP_CREDENTIALS_FILE`; fix the operator env, then `huaweicloud_gaussdb_data_restart` only if the env itself changed. |
| Channel mismatch is rejected | A DML sent to the READ channel (or vice versa) is refused by the SQL whitelist — pick the tool matching the statement class.                                                                 |
| DDL is double-gated          | `ENABLE_DDL=true` alone is not enough; the call carries its own confirmation envelope. Only pass it after the user approved this exact DDL.                                                  |
| SQL errors fail fast         | DAS swallows errors at the status layer; the server raises `GAUSSDB_DATA_MCP_SQL_ERROR` — do not treat a silent success as success without a result body.                                    |

## Cross-Skill References

- Instance lifecycle, backups, parameters, monitoring, orders: `huawei-cloud-gaussdb-mcp` (the management plane; reuses the devkit S1 credentials — this data plane does not).
- IAM permissions per DAS API: see the DAS permission reference on support.huaweicloud.com.
