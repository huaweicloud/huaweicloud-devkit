# retrieve_skill legacy skill-name migration (Issue #930)

v2 renamed eight service skills to the `huawei-cloud-*` family. `huaweicloud_retrieve_skill` now resolves the retired names through a static alias map, returns the canonical skill payload unchanged, and adds an additive `alias` object (`requested`, `canonical`, `notice`). Unknown names still fail with the existing not-found error, and the canonical skill's pack-enablement gate applies unchanged.

| Retired name        | Current skill directory                    |
| ------------------- | ------------------------------------------ |
| `huawei-gaussdb`    | `huawei-cloud-gaussdb-instance-management` |
| `huawei-dds-dcs`    | `huawei-cloud-dds-dcs-instance-management` |
| `huawei-dew`        | `huawei-cloud-dew-key-management`          |
| `huawei-cts`        | `huawei-cloud-cts-trace-management`        |
| `huawei-waf-aad`    | `huawei-cloud-waf-aad-rule-management`     |
| `huawei-apig`       | `huawei-cloud-apig-instance-management`    |
| `huawei-deployment` | `huawei-cloud-deployment-task-management`  |
| `huawei-smn-dms`    | `huawei-cloud-smn-dms-message`             |

Callers holding a retired name should update to the current directory name. The alias map only points at directories that exist in the generated skills tree; no duplicate skill directory is shipped.
