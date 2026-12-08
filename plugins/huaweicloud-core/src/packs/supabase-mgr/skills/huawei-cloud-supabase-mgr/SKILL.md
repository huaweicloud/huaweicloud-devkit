---
name: huawei-cloud-supabase-mgr
version: 1
description: RDS Supabase application lifecycle management through the devkit's MCP face (huaweicloud_supabase_mgr_call) — creation orchestration, scenario-based creation (new/linked PostgreSQL instance), EIP, SSL, OBS storage, auth/login, API keys, prepaid orders, app & managed-instance lifecycle, security groups, deletion and residual cleanup. Use when creating/operating/decommissioning an RDS Supabase application on Huawei Cloud. NOT for: database SQL and data operations (use the supabase-data face, huawei-cloud-supabase-data), direct hcloud/KooCLI cloud ops outside this tool surface.
---

# RDS Supabase 应用管理（管理面 MCP）

devkit 代理官方 `mcp_huaweicloud_rds_supabase_mgr` 服务（58 工具）。所有调用走 `huaweicloud_supabase_mgr_call`（tool + toolArgs）；`huaweicloud_supabase_mgr_list_tools` 看实时工具面。凭据自动来自 devkit S1——不要配置 AK/SK。

## 工具分组

| 组         | 工具（节选）                                                                                                                                                                                      | 备注                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 发现与编排 | `get_supabase_capabilities`, `plan_supabase_creation_arrangement`, `discover_*`, `list_supabase_flavors_with_azs`, `list_supabase_manageable_instances`, `discover_network_for_create`            | 创建前置由 plan 一次完成，仅规划不建资源    |
| 创建       | `create_supabase_with_new_instance`（推荐）, `create_supabase_link_exist_instance`                                                                                                                | 安全组/OBS 自动准备，一次提交               |
| 公网与 SSL | `create_supabase_eip`, `bind_supabase_eip`, `change_supabase_eip`, `list_ssl_certificates`, `purchase_supabase_ssl_cert`, `change_supabase_ssl`                                                   | EIP 空闲优先；绑定后须同步 api_external_url |
| 存储       | `discover_supabase_storage`, `create_supabase_new_obs`, `update_supabase_storage`                                                                                                                 | 私有桶；临时凭证检测                        |
| 认证与密钥 | `show_supabase_auth_config`, `update_supabase_auth_*`, `list_supabase_api_keys`, `reset_supabase_api_key`, `deliver_supabase_api_key`                                                             | Key 值落受保护本地文件                      |
| 生命周期   | `start/stop/restart_supabase_application`, `show_supabase_managed_instance`, `start/stop/restart_supabase_managed_instance`                                                                       | 先启实例再启应用；异步 job 跟踪             |
| 订单       | `get_supabase_order`, `pay_supabase_order`, `cancel_supabase_order`                                                                                                                               | 金额币种逐项核对，折扣单拒付                |
| 安全组     | `list/show/create_supabase_security_group`, `add/delete_supabase_security_group_rule`, `delete_supabase_security_group`, `change_supabase_security_group`                                         | 内部走 KooCLI；换绑=多组全量替换            |
| 删除与清理 | `delete_supabase_application`, `delete_supabase_managed_instance`, `delete_supabase_eip`, `clean_supabase_obs_ws`, `delete_supabase_obs`, `show_supabase_residuals`, `cleanup_supabase_residuals` | 四层防误校验；计费门禁                      |
| 任务       | `show_operation_job_status`, `wait_operation_job_complete`, `show_supabase_creation_progress`                                                                                                     | 所有写操作异步，跟踪到终态                  |

## 确认模型（服务端自治，devkit 透传）

- **两段式**：WRITE/DANGEROUS 先 `confirm=false` 拿 `plan_id` 预览，向用户复核后**相同参数** `confirm=true` + `plan_id` 提交；任一参数变更须重新预览。
- **DANGEROUS**（删除/支付/启停/改密/重置 Key）必须用户对具体操作点头——任务级同意不算。
- **秘密不进对话**：密码、SMTP、OBS 凭据写入请求注册表文件（`~/.config/huaweicloud/supabase-requests.json`，已由 devkit 默认注入），调用只传 `request_ref` 别名。
- `HUAWEICLOUD_MCP_READ_ONLY`（operator env）拦截全部写。

## Traps

| Trap                      | Why                                                                 |
| ------------------------- | ------------------------------------------------------------------- |
| job completed ≠ 完成      | 受理成功只是云 API 受理；回查 `show_supabase_application` 确认      |
| 停应用不停实例            | 托管实例继续计费；省钱用 `stop_supabase_managed_instance`（仅按需） |
| 启动顺序                  | 先启实例、再启应用——启动应用不会拉起实例                            |
| 换绑=全量替换             | `change_supabase_security_group` 清单即最终清单，漏列即摘除         |
| 包周期实例不可 API 级联删 | `delete_managed_instance=true` 会被拒；走控制台退订                 |
| 创建要请求注册表          | 未配置 REQUESTS_FILE 时创建预览报错；devkit 已默认注入              |

## Cross-Skill References

- 库内 SQL/表结构/用户/存储桶操作：`huawei-cloud-supabase-data`（数据面）。
- KooCLI 边缘操作（0.0.0.0/0 放行、地址组）：工具按设计拒绝时才用 hcloud 原生命令。
