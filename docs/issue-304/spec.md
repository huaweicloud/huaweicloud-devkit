# Issue #304 需求规格：登录授权与临时凭据自助化

## 背景

开发者反馈：终端手工配置 AK/SK 成本高，首次使用不友好，长期 AK/SK 暴露风险大。Issue 正文已收敛为 R1/R2/R3 三个可独立交付项。本规格覆盖本次交付范围 **R3 + R2（生命周期部分）**，R1 依赖统一登录服务端排期，不在本次实现。

## 目标

1. **R3 安装流程引导**：安装完成后检测六层凭据解析链是否拿到可用凭据；无凭据时输出可复制执行的配置引导（命令 + 网页入口），安装退出码保持 `0`，不阻塞；CI/非交互通过显式开关跳过。
2. **R2 临时凭据生命周期**：`auth status` 展示凭据来源、到期时间与剩余有效期；临时凭据过期时，云命令返回结构化中文提示「凭据已过期，请续期」并给出续期入口，不暴露签名原始报文。

## 现状核查

- 六层解析链：运行时 → 会话 S1（`configuredBySession`）→ 环境变量 → CodeArts → S1 全局 → KooCLI profile。
- STS 签名链路已可用：OBS `x-amz-security-token`（#1026）、STS `GetCallerIdentity`（#1137）、`CREDENTIAL_EXPIRED` 快失败与到期状态计算（d0bd3f7d）。
- 缺口：
  - `install` 结束无条件提示 `auth init`，不区分是否已有可用凭据，也不区分 CI。
  - CLI `auth status` 未打印 `stsExpiry`/来源，仅打印 vault/OBS/KooCLI 是否存在。
  - `CREDENTIAL_EXPIRED` 与 `explain_error` 的过期提示为英文，未给出中文「请续期」与续期入口。

## 需求

### R3 安装引导

- 检测复用运行时同一套分层解析（占位符不算）：按层叠加补齐，跨层补齐（如 env AK + S1 SK）同样视为「已有凭据」；CodeArts 层仅在 CodeArts 上下文内参与，与签名路径口径一致。
- 无凭据：
  - 打印引导块：网页创建/查看访问密钥入口 URL、`npx huaweicloud-devkit auth init` 命令、平台注入与凭据状态自查入口。
  - 安装退出码保持 `0`；引导不发起交互、不阻塞。
- 已有凭据：不输出引导块。
- `install --no-guide` 或 `CI` 环境变量为真：不输出引导块（安装行为不变）。

### R2 临时凭据生命周期

- `auth status` 输出：
  - 当前生效来源（解析链实际生效层）：`runtime` / `s1-session` / `env` / `codearts` / `s1` / `koocli` / `none`；跨层补齐时额外标出 AK/SK 各自来源。
  - 临时 STS 状态：`valid` / `expiring_soon`（≤5 分钟）/ `expired` / `unknown`。
  - 到期时间（UTC）与剩余有效期。
  - 过期或临近过期时给出续期入口。
- 云命令在临时凭据过期时返回中文结构化提示「凭据已过期，请续期」+ 续期命令，保留 `code=CREDENTIAL_EXPIRED` 供程序判断。
- `explain_error` 在临时凭据过期时优先给出同一提示。

## 非目标

- 不改变六层凭据解析优先级。
- 不长期明文落盘 AK/SK。
- 不替代 DevSpace 平台注入的零配置路径。
- R1 网页登录/扫码授权（依赖服务端 device/OAuth 授权码）不在本次实现。
- agency 服务端换发流程依赖账号内 agency 配置与服务端配合，本次仅交付生命周期诊断与续期入口，不实现服务端换发。

## 验收标准

- [x] 干净环境 `install` 成功且出现引导，退出码 0。
- [x] 已有凭据环境 `install` 不出现引导。
- [x] `--no-guide` 或 `CI` 下不出现引导。
- [x] 引导命令可直接复制执行。
- [x] `auth status` 展示来源、到期时间与剩余有效期。
- [x] 六层来源均可显示，且与运行时解析结果一致（不存在「来源 none 但可用」或反之）。
- [x] `install --no-guide` 在 `help` 中可见。
- [x] 临时凭据过期时云命令返回中文「凭据已过期，请续期」提示与续期入口。
