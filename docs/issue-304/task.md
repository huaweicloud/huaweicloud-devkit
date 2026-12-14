# Issue #304 任务拆解

| #   | 任务                               | 产物                                 | 验证                              |
| --- | ---------------------------------- | ------------------------------------ | --------------------------------- |
| 1   | 新增六层凭据探测与引导构建模块     | `src/auth/install-guide.mjs`         | 单测：来源检测、引导抑制矩阵      |
| 2   | 接入 install 流程                  | `src/setup-cli.mjs`                  | 集成：干净/有凭据/CI/`--no-guide` |
| 3   | `auth status` 展示来源、到期、剩余 | `src/setup-cli.mjs`                  | 集成：临时 STS 输出               |
| 4   | 过期中文提示与续期入口             | `hcloud-cli.mjs`、`tools.mjs`        | 更新既有断言                      |
| 5   | 文档                               | `docs/issue-304/{spec,plan,task}.md` | 自审查                            |

## 提交拆分

1. `feat(auth): install 无凭据引导（R3, #304）`
2. `feat(auth): auth status 临时凭据生命周期与过期续期提示（R2, #304）`
3. `test(auth): 覆盖有/无凭据与 CI 非交互场景（#304）`

## 回归风险

- `cmdInstall` 输出编号变化：无测试硬断言编号，风险低。
- `CREDENTIAL_EXPIRED` 文案变化：同步更新既有测试。
- `auth status` 增加输出行：不影响结构化返回。
