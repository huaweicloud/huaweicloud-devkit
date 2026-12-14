# Issue #304 实现方案

## 模块划分

### 新增 `plugins/huaweicloud-core/src/auth/install-guide.mjs`

纯逻辑 + 只读探测，便于单测：

- `detectCredentialSource({ env })`：按六层顺序返回来源标识或 `null`。
  - runtime（`hasRuntimeCredentials`）
  - S1 会话（`configuredBySession === true` 且有 AK/SK）
  - env（`HW_ACCESS_KEY` / `HW_SECRET_KEY` 真值，占位符不算）
  - CodeArts（`readCodeArtsCredentials`）
  - S1 全局（普通 AK/SK）
  - KooCLI profile（当前 profile 有 AK 或加密存储）
- `isCiEnvironment(env)`：`CI` 为真且非 `false/0/no`。
- `resolveGuideRegion(...)`：从 env/S1 取 region，缺省 `cn-north-4`。
- `buildInstallGuide({ source, region, ci, noGuide })`：返回 `{ show, reason, text }`，suppression 优先级 `noGuide > ci > 已有凭据`。

### `cmdInstall`（`src/setup-cli.mjs`）

- 安装成功后计算 `source = detectCredentialSource()` 与 `buildInstallGuide(...)`。
- 有引导时打印引导块；`下一步` 列表仅在无凭据且未抑制时保留 `auth init` 一项，其余步骤编号动态顺延。
- 退出码不变（仍为 0）。
- 支持 `--no-guide`（`process.argv.includes`）。

### R2：`auth status` 展示与过期提示

- `printAuthStatus`：从 `getAuthStatus()` 读取 `credentialPanel` / `stsExpiry`，输出 active source、STS 状态、到期 UTC、剩余时间；`expiring_soon`/`expired` 时追加续期入口。
- `hcloud-cli.runHcloud`：`CREDENTIAL_EXPIRED` 错误文案改为中文「凭据已过期，请续期」+ 续期入口，保留 `code`。
- `tools.explain_error`：同文案，保留英文关键词兼容既有诊断文本。

## 数据流

```
install → detectCredentialSource（只读六层）
        → buildInstallGuide → stdout（无凭据且未抑制）

auth status → getAuthStatus（已有 stsExpiry/credentialPanel）
            → printAuthStatus（新增来源/到期/剩余）

hcloud 命令 → isTemporaryStsExpired → CREDENTIAL_EXPIRED（中文续期提示）
```

## 安全

- 不打印 AK/SK/securityToken，仅打印状态、到期时间、剩余时间。
- 引导中的网页入口为华为云控制台公开 URL。
- 探测只读，不写凭据文件。

## 测试策略

新增 `test/issue-304-install-onboarding.test.mjs`：

- 单元：六层来源检测（env/S1/KooCLI/None）。
- 单元：guide 显示/抑制矩阵（无凭据、有凭据、`--no-guide`、CI）。
- 集成：`bin/setup.cjs install --target opencode` 在干净 home 输出引导且退出 0；有 env 凭据时不输出；`CI=1`/`--no-guide` 时不输出。
- 集成：`auth status` 在临时 STS 下输出来源与剩余有效期。
- 更新 `hcloud-cli` / `tools` 既有过期断言为中文提示。

## 评审修正（第二轮，PR #1250）

- **检测与运行时同源**：`credentials.resolveCredentialLayers` 承载六层叠加并返回生效层，`resolveCredentials` 与 `detectCredentialSource` 共用同一实现，消除两处口径分歧。
  - CodeArts 层仅在 `isCodeArtsContext()` 内参与（与运行时一致），不再在非 CodeArts 环境误抑制引导。
  - 支持跨层补齐（如 env AK + S1 SK）：按 AK 生效层归属来源，并以 `mixed` 标出配对来源。
- **`auth status` 来源取解析结果**：改用 `getAuthStatus().credentialSource`（六层枚举），不再用存储形态 `credentialPanel.activeSource`，修复 env / CodeArts / KooCLI / s1-session 场景显示 `none` 与 Resolution layer 自相矛盾的问题；`credentialPanel.activeSource` 保留给程序化消费方。
- **`--no-guide` 写入 CLI help**：选项说明与示例各一处，便于安装后跳过引导。
- **测试补全**：六层来源逐一覆盖、CodeArts 上下文门控、跨层补齐、检测与运行时一致性矩阵、`expiring_soon` 窗口、`--no-guide` 帮助可见性。
