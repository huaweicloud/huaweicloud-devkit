# 数据面接入与绑定（devkit 能力包）

在 devkit 中，数据面服务器由 `supabase-data` 能力包作为子进程自动拉起（源码方式：devkit 按环境变量 `HUAWEICLOUD_SUPABASE_REPO` 指向的检出运行 `uv --directory server/mcp_huaweicloud_rds_supabase`）。**无需手动安装或注册 MCP 服务器**。

## 绑定档案（profile）

网关地址与密钥通过本地绑定档案承载（密钥值不进对话）：

```
~/.config/huaweicloud/supabase-bindings.json
```

```json
{
  "default": "<profile 名>",
  "profiles": {
    "<profile 名>": {
      "url": "http(s)://<rds_supabase_eip>:8443",
      "anon_key_file": "<anon 密钥文件路径>",
      "service_role_key_file": "<service-role 密钥文件路径>"
    }
  }
}
```

- 密钥写在文件里（如 `~/.config/huaweicloud/supabase-keys/anon.txt`、`service_role.txt`），档案里只留文件引用
- `huaweicloud_supabase_data_call` 的可选 `profile` 参数切换绑定；切换前会先验证新 profile，失败不影响当前会话
- **service-role 密钥绕过 RLS**：profile 只指向可信应用

## 环境变量（子进程由 devkit 注入，一般无需手配）

| 变量                                          | 必需 | 说明                              |
| --------------------------------------------- | ---- | --------------------------------- |
| HUAWEICLOUD_MCP_RDS_SUPABASE_URL              | 是   | 网关基础 URL（来自 profile）      |
| HUAWEICLOUD_MCP_RDS_SUPABASE_ANON_KEY         | 是   | 匿名密钥（来自 profile）          |
| HUAWEICLOUD_MCP_RDS_SUPABASE_SERVICE_ROLE_KEY | 否   | 启用 RPC SQL 通道（来自 profile） |
| HUAWEICLOUD_MCP_READ_ONLY                     | 否   | 拦截全部 WRITE 工具               |
| HUAWEICLOUD_MCP_GUARDRAILS_CONFIG             | 否   | block/confirm/warn 规则           |
| HUAWEICLOUD_MCP_PROTECTED_IDS/NAMES/TAGS      | 否   | 保护名单                          |
| HUAWEICLOUD_MCP_AUDIT_FILE                    | 否   | JSONL 审计文件                    |

## execute_sql 函数部署

数据库侧需预先部署 `execute_sql` 加固 RPC 方法（仅 service_role 可调用、`read_only` 语句白名单）。经 psql 或管理通道部署一次即可；未部署时仅 execute_sql 不可用，其余工具不受影响。
