---
name: huawei-cloud-supabase-data
version: 1
description: RDS Supabase data-plane operations through the devkit's MCP face (huaweicloud_supabase_data_call) — structure query, hardened execute_sql (init.sql migrations), GoTrue auth user management, storage bucket config, security/performance advisors, deep inspection (definitions, index & vector stats, pg_cron, slow-query plans). Use when a running RDS Supabase app needs database/backend operations: deploying init.sql, checking RLS, managing users, tuning queries. NOT for: app/instance cloud lifecycle (use huawei-cloud-supabase-mgr), direct database connections (unsupported — everything goes through the Kong gateway).
---

# RDS Supabase 数据面操作

devkit 代理官方 `mcp_huaweicloud_rds_supabase` 服务（35 工具，六大能力域）。所有调用走 `huaweicloud_supabase_data_call`（tool + toolArgs + 可选 profile）；不直连数据库，全部经 Kong 网关加固 RPC。

## 绑定（profile）

- 绑定文件 `~/.config/huaweicloud/supabase-bindings.json`：`{"default":"<名>","profiles":{"<名>":{"url":"http(s)://<eip>:8443","anon_key_file":"<文件>","service_role_key_file":"<文件>"}}}` —— key 值在文件里，不进对话
- 调用带 `profile: "<名>"` 切换应用；不带用 default。切换会回收子进程换绑定
- **service-role key 绕过 RLS**：profile 只指向可信应用；巡检类任务建议 operator 开 `HUAWEICLOUD_MCP_READ_ONLY=true`

## 工具分组

| 组     | 工具                                                                                                                                                                                     | 备注                                                                                    |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 结构   | `list_tables`, `list_table_columns`, `list_indexes`, `list_constraints`, `list_foreign_keys`, `list_rls_policies`, `get_rls_status`, `list_triggers`, `list_database_functions`          | 按 schema/table 过滤                                                                    |
| SQL    | `execute_sql`                                                                                                                                                                            | 唯一 SQL 通道：service-role 加固 RPC + 库内 read_only 白名单；init.sql 迁移批单事务部署 |
| 认证   | `list_auth_users`, `get_auth_user`, `create_auth_user`, `update_auth_user`, `delete_auth_user`                                                                                           | GoTrue 管理 API；删除不可逆                                                             |
| 存储   | `get_storage_config`, `update_storage_config`, `list_storage_objects`                                                                                                                    | 部分直连工具在此部署形态不可用                                                          |
| 体检   | `get_advisors`（security/performance）, `get_database_connections`, `get_database_stats`                                                                                                 | RLS 缺失识别                                                                            |
| 深巡检 | `get_function_definition`, `get_trigger_definition`, `get_index_stats`, `get_vector_index_stats`, `list_cron_jobs`, `get_cron_job_history`, `explain_query`, `list_available_extensions` | explain ANALYZE 会实际执行                                                              |

## 典型链路

1. 摸底：`get_project_url`（验绑定）→ `list_tables` → `get_rls_status` → `get_advisors(type=security)`
2. 部署后端：`execute_sql(read_only=false)` 执行 init.sql（建表/授权/RLS/函数）→ 前端经 REST 消费
3. 排障：`explain_query(ANALYZE)` → `get_index_stats` → `get_database_connections`

## Traps

| Trap                    | Why                                                         |
| ----------------------- | ----------------------------------------------------------- |
| 绑定文件不存在          | 工具只返回配置指引，不暴露任何库——先建 profile              |
| execute_sql 白名单      | 库内 read_only 白名单限制语句形态；报错看返回的 denied 原因 |
| delete_auth_user 不可逆 | 提前告知下游                                                |
| pg_cron/pgvector 未装   | 对应 list 工具返回空，不是错误                              |
