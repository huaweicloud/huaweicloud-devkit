# HuaweiCloud DevKit

[![Discussions](https://img.shields.io/badge/Discussions-Join%20the%20discussion-blue)](https://github.com/huaweicloud/huaweicloud-devkit/discussions)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![CI](https://github.com/huaweicloud/huaweicloud-devkit/actions/workflows/ci.yml/badge.svg)](https://github.com/huaweicloud/huaweicloud-devkit/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/huaweicloud-devkit)](https://www.npmjs.com/package/huaweicloud-devkit)
[![Beta](https://img.shields.io/badge/beta-v2.0.0-orange)](https://github.com/huaweicloud/huaweicloud-devkit)

**中文 | [English](README.md)**

帮助 AI 编码助手安全、准确地使用华为云——一站式集成云知识、CLI 工具和安全护栏。

支持 OpenCode、Codex、Codex Desktop、码道（CodeArts Agent）、码道工作空间（CodeArts Work）、WorkBuddy、DeepSeek Harness（DSH）、OfficeAce、Hermes、OpenClaw、AtomCode（共 11 个可安装目标，与 `SUPPORTED_AGENT_TARGETS` 一致）。

## 前置条件

- Node.js >= 22.19

> **国内用户**：使用默认 npm 镜像时可能遇到下载缓慢或连接失败的问题，建议配置华为云 npm 镜像：
>
> ```bash
> npm config set registry https://mirrors.huaweicloud.com/repository/npm/
> ```
>
> 恢复默认镜像：`npm config delete registry`
>
> **镜像滞后**：npm 镜像（npmmirror、mirrors.huaweicloud.com）在新版本发布后可能滞后官方源数小时。若安装报 `ETARGET` 或拿到旧版本，改用官方源安装：
>
> ```bash
> npx --yes --registry=https://registry.npmjs.org huaweicloud-devkit install --target <target>
> ```

## 快速开始

> 省略 `--target` 时，安装器会自动检测机器上的 agent：
>
> - **未检测到**：交互终端会询问你如何继续（指定 target 安装 / 全部安装 / 接入通用 MCP agent）；非交互终端报错并列出支持列表。
> - **检测到单个**：直接安装到该 agent。
> - **检测到多个**：交互终端弹出多选；非交互终端报错并提示 `--target <agent>` 或 `--target all`。
>   需要一步全量安装时执行 `npx --yes huaweicloud-devkit install --target all`（Codex 缺少 CLI 时跳过）。

以下为全局命令（一次性作用于所有 agent）：

```bash
npx --yes huaweicloud-devkit version  # 查看 CLI 版本和各 agent 已安装的插件版本
npx --yes huaweicloud-devkit packs status  # 查看各 agent 的能力包启用面（DEVKIT_PACKS）
npx --yes huaweicloud-devkit uninstall --target all --clean-global  # 一并删除 KooCLI、OBS 配置与 open-mcp-gateway
```

### OpenCode

```bash
npx --yes huaweicloud-devkit install --target opencode
```

安装后**重启会话**。

```bash
npx --yes huaweicloud-devkit doctor --target opencode
npx --yes huaweicloud-devkit status --target opencode
npx --yes huaweicloud-devkit update --target opencode
npx --yes huaweicloud-devkit uninstall --target opencode
rm -rf ~/.npm/_npx/  # 仅 Linux/macOS；Windows：rmdir /s /q %LOCALAPPDATA%\npm-cache\_npx
```

### Codex

```bash
npx --yes huaweicloud-devkit install --target codex
```

安装后**重启 Codex 会话**。

```bash
codex plugin list  # 验证 huaweicloud-devkit@huaweicloud-devkit 已安装并启用
npx --yes huaweicloud-devkit doctor --target codex
npx --yes huaweicloud-devkit status --target codex
npx --yes huaweicloud-devkit update --target codex
npx --yes huaweicloud-devkit uninstall --target codex
```

随后在 Codex 中提及 `@huaweicloud-devkit`，或直接描述华为云任务。

> **需要 Codex CLI** — `codex` 命令必须在 PATH 中。若 Codex 通过 WindowsApps（Microsoft Store）安装，请使用 `--target codex-desktop` 替代。运行 `codex --version` 验证 CLI 可用性。

### Codex Desktop

当 Codex CLI 不可用，或 Windows 上通过 WindowsApps 安装 Codex 时，使用此目标。

```bash
npx --yes huaweicloud-devkit install --target codex-desktop
```

安装后**重启 Codex Desktop 会话**。

```bash
npx --yes huaweicloud-devkit doctor --target codex-desktop
npx --yes huaweicloud-devkit status --target codex-desktop
npx --yes huaweicloud-devkit update --target codex-desktop
npx --yes huaweicloud-devkit uninstall --target codex-desktop
```

随后在新的 Codex Desktop 任务中提及 `@huaweicloud-devkit`，或直接描述华为云任务。

### CodeArts Agent（码道）

```bash
npx --yes huaweicloud-devkit install --target codearts
```

安装后**重启会话**。

```bash
npx --yes huaweicloud-devkit doctor --target codearts
npx --yes huaweicloud-devkit status --target codearts
npx --yes huaweicloud-devkit update --target codearts
npx --yes huaweicloud-devkit uninstall --target codearts
```

> **沙箱模式**：码道默认沙箱模式会阻止 KooCLI 运行。`install-hcloud` 自动检测并给出指引——请在码道外终端安装使用 KooCLI，或在码道设置中关闭沙箱模式（设置 → 对话流 → 智能体 终端命令运行模式 → 自动运行）。

### CodeArts Work（码道工作空间）

```bash
npx --yes huaweicloud-devkit install --target codearts-work
```

安装后**重启会话**。

```bash
npx --yes huaweicloud-devkit doctor --target codearts-work
npx --yes huaweicloud-devkit status --target codearts-work
npx --yes huaweicloud-devkit update --target codearts-work
npx --yes huaweicloud-devkit uninstall --target codearts-work
```

> **CodeArts Work**（工作空间，appId: `com.codearts.work`）使用用户级配置 `%USERPROFILE%\.codeartswork\`，不创建项目级目录。

### WorkBuddy

```bash
npx --yes huaweicloud-devkit install --target workbuddy
```

安装后**重启会话**。

```bash
npx --yes huaweicloud-devkit doctor --target workbuddy
npx --yes huaweicloud-devkit status --target workbuddy
npx --yes huaweicloud-devkit update --target workbuddy
npx --yes huaweicloud-devkit uninstall --target workbuddy
```

### DeepSeek Harness（DSH）

```bash
npx --yes huaweicloud-devkit install --target dsh
```

安装后**重启 DSH 会话**。

```bash
npx --yes huaweicloud-devkit doctor --target dsh
npx --yes huaweicloud-devkit status --target dsh
npx --yes huaweicloud-devkit update --target dsh
npx --yes huaweicloud-devkit uninstall --target dsh
```

> DSH V1 通过 `@deepseek-ai/dsh-mcp-client` 复用现有 MCP Server。如果安装器提示客户端未检测到，请执行：`npx @deepseek-ai/dsh plugin --profile web add @deepseek-ai/dsh-mcp-client`。

### OfficeAce

```bash
npx --yes huaweicloud-devkit install --target officeace
```

安装后**重启 OfficeAce**。

```bash
npx --yes huaweicloud-devkit doctor --target officeace
npx --yes huaweicloud-devkit status --target officeace
npx --yes huaweicloud-devkit update --target officeace
npx --yes huaweicloud-devkit uninstall --target officeace
```

### Hermes

```bash
npx --yes huaweicloud-devkit install --target hermes
```

安装后**重启 Hermes 会话**。

```bash
npx --yes huaweicloud-devkit doctor --target hermes
npx --yes huaweicloud-devkit status --target hermes
npx --yes huaweicloud-devkit update --target hermes
npx --yes huaweicloud-devkit uninstall --target hermes
```

> **卸载说明**：Linux 上卸载后执行 `rm -rf ~/.npm/_npx/* && npm cache clean --force` 确保下次全新安装。Windows 上先关闭所有 Hermes 会话（释放文件锁），卸载后检查 `%LOCALAPPDATA%\hermes\config.yaml` 是否有 YAML 损坏，如有残留文件手动删除 `%LOCALAPPDATA%\hermes\huaweicloud-plugins`。
> **安全钩子（Safety hooks）**：安装器会在 `config.yaml` 中写入 shell hooks 配置（`hooks.pre_tool_call`），拦截不安全的终端命令，如读取凭据文件、导出环境变量、未审批的 `hcloud` 写操作。Hermes 首次使用时会弹出同意提示，可批准或设置 `hooks_auto_accept: true` 自动批准。
> **MCP Python SDK**：安装器会自动安装 Hermes 所需的 `mcp` Python 包。如果 doctor 显示 `[FAIL] Hermes MCP Python SDK`，手动执行 `pip3 install mcp`。
> **Windows**：参见 [docs/hermes-windows.md](docs/hermes-windows.md) 了解已知问题和解决方法。

### OpenClaw

```bash
# 推荐方式 (ClawHub)
openclaw plugins install clawhub:huaweicloud-devkit
openclaw plugins uninstall huaweicloud-devkit
openclaw plugins update huaweicloud-devkit
```

安装后**重启 OpenClaw**。如提示安全风险确认，加 `--acknowledge-clawhub-risk`。

```bash
# 或通过 npx
npx --yes huaweicloud-devkit install --target openclaw
npx --yes huaweicloud-devkit status --target openclaw
npx --yes huaweicloud-devkit update --target openclaw
npx --yes huaweicloud-devkit uninstall --target openclaw
rm -rf ~/.npm/_npx/  # 仅 Linux/macOS；Windows：rmdir /s /q %LOCALAPPDATA%\npm-cache\_npx
```

### AtomCode

```bash
npx --yes huaweicloud-devkit install --target atomcode
```

安装后**重启 AtomCode 会话**。

```bash
npx --yes huaweicloud-devkit doctor --target atomcode
npx --yes huaweicloud-devkit status --target atomcode
npx --yes huaweicloud-devkit update --target atomcode
npx --yes huaweicloud-devkit uninstall --target atomcode
```

### 其他 Agent

任何支持 MCP 协议的 Agent，直接使用标准 MCP 配置：

```json
{
  "mcpServers": {
    "huaweicloud-devkit": {
      "command": "npx",
      "args": ["-y", "-p", "huaweicloud-devkit", "huaweicloud-devkit-mcp"]
    }
  }
}
```

无需预安装 — `npx` 自动处理一切。

**仅遥测识别的 Agent**：devkit 的遥测检测器（`plugins/huaweicloud-core/src/telemetry/agent-registry.ts`，`AGENTS`）共识别 25 个 agent id：上方 11 个可安装目标、2 个无专用 `--target` 的额外识别 id（`codearts-web`、`codearts-work-npx`，遥测按各自 id 独立上报，不归并到对应安装目标），以及 12 类**没有专用 `--target` 安装路径**、仅用于遥测识别的 Agent：`cursor`、`claude-code`、`cline`、`github-copilot`、`windsurf`、`kimi`、`gemini-cli`、`augment-cli`、`aider`、`tongyi-lingma`、`amazon-q`、`continue`。这 12 类请使用上方通用 MCP 配置接入；只有本文开头的 11 个目标可通过 `--target` 安装。

> 像上面这种手动 MCP 注册方式，请勿在配置里写凭据。`HW_ACCESS_KEY`/`HW_SECRET_KEY` 是保留给**平台/CI 注入**的账号用的（例如 DevSpace 托管的默认账号）——自己的账号统一通过 `npx huaweicloud-devkit auth init` 配置（唯一入口），会话内切换账号用 `huaweicloud_auth_init` / `huaweicloud_auth_switch` MCP 工具。完整凭据解析优先级见 `plugins/huaweicloud-core/skills/huaweicloud-cli-and-auth/SKILL.md`。

#### 通过 Remote（HTTP）连接

若 Agent 支持 `type: "remote"`（Streamable HTTP）而非 stdio，可在本地先启动 devkit 的远程 MCP 服务器：

```bash
npx --yes huaweicloud-devkit-mcp --transport remote
```

默认监听 `127.0.0.1:9528`。随后以远程方式连接（以 opencode 为例）：

```jsonc
{
  "mcp": {
    "huaweicloud-devkit": {
      "type": "remote",
      "url": "http://localhost:9528",
      "enabled": true,
    },
  },
}
```

> 端口被占用时用 `--port <端口>` 换端口，`url` 同步修改；需要局域网访问时加 `--host 0.0.0.0`。remote 服务器默认不内置鉴权，须加 `--auth-password-file <文件>` 才启用密码校验——请勿匿名暴露到公网。

### 服务器模式（systemd，Linux）

以一对加固的 systemd 服务运行 MCP server：专用 OS 用户 + 自动生成的鉴权密码，适合无人值守/运维环境。

```bash
sudo npx --yes huaweicloud-devkit install-server            # 默认：/opt/kunpeng，业务端口 8088，工具端口 7088，用户 devkit
sudo npx --yes huaweicloud-devkit install-server --install-path /opt/kunpeng --port 8088 --tool-port 7088 --user devkit
sudo npx --yes huaweicloud-devkit uninstall-server          # 追加 --remove-user 可删除服务用户
```

它会创建：

- 专用系统用户（默认 `devkit`，nologin shell），两个服务均以该用户运行
- `huaweicloud-devkit.service`（业务端口，默认 8088）与 `huaweicloud-devkit-tool.service`（工具端口，默认 7088）
- 自动生成的鉴权密码 `<install-path>/devkit/server/.auth-password`（0600，属主为服务用户）；所有 RPC 需携带 `Authorization: Bearer <密码>` 或 `x-devkit-password: <密码>` —— `GET /health` 保持开放供探活
- 自包含运行时 `<install-path>/devkit/app`（缺 Node.js 22.19+ 时自动下载）
- 幂等可重跑；追加 `--rotate-password` 可重新生成密码
- 重跑或轮换密码会使两个服务各重启一次（短暂停机窗口）；重启完成后旧密码立即失效

装机不会改动任何防火墙规则：检测到 firewalld 在运行时，安装输出会原样打印 `--add-port` 命令由你自己执行；其他发行版请按各自防火墙工具放行两个端口。

注意：remote 传输没有会话可承载交互确认，写操作自动回退令牌审批——在服务器上用 `npx huaweicloud-devkit approve <token>` 确认写命令。

### 安装 KooCLI

```bash
npx --yes huaweicloud-devkit install-hcloud
```

### 配置凭据

```bash
npx --yes huaweicloud-devkit auth init
```

一步同步 AK/SK 到 KooCLI、OBS 和沙箱接口——这是**唯一入口**，切勿把 AK/SK 手写进 Agent 或 shell 配置。

**会话内切换账号**：使用 MCP 工具 `huaweicloud_auth_init`（内存态，优先级最高）或 `huaweicloud_auth_switch`（`temporary` / `persist` / `clear`）。在沙箱/DevSpace 环境中若默认账号经 `HW_ACCESS_KEY`/`HW_SECRET_KEY` 注入，单纯 `auth init` 无法覆盖——需 `huaweicloud_auth_switch action=persist` 让会话账号生效。

**凭据解析优先级**（从高到低）：

| #   | 来源                                          | 由谁设置                                                                      |
| --- | --------------------------------------------- | ----------------------------------------------------------------------------- |
| 1   | 运行时（会话）凭据                            | `huaweicloud_auth_init` / `huaweicloud_auth_switch action=temporary`          |
| 2   | 带 `configuredBySession: true` 的 S1 全局文件 | `huaweicloud_auth_switch action=persist`                                      |
| 3   | 环境变量（`HW_ACCESS_KEY`/`HW_SECRET_KEY`）   | 平台/DevSpace 注入的默认账号                                                  |
| 4   | CodeArts / CodeArts Work                      | `.codeartsdoer/mcp/mcp_settings.json` / `.codeartswork/mcp/mcp_settings.json` |
| 5   | S1 全局文件（无会话标记）                     | `auth init`                                                                   |
| 6   | KooCLI profile                                | `~/.hcloud/config.json`（仅 KooCLI 命令）                                     |

> **安全**：切勿把自己账号的 AK/SK 写入 MCP 配置的 `env` 字段——会以明文存储，配置文件提交 git 时即泄密；`env` 仅用于平台/CI 注入。

完整说明：`plugins/huaweicloud-core/skills/huaweicloud-cli-and-auth/SKILL.md`。

### 安装所有 Agent

```bash
npx --yes huaweicloud-devkit install --target all
```

### 更新所有 Agent

```bash
npx --yes huaweicloud-devkit@latest version
npx --yes huaweicloud-devkit@latest update --target all
```

`update` 是增量更新——只刷新已安装的文件，不动配置文件。请务必保留 `@latest`，确保 npm 获取最新版本而非本地缓存的旧版本。

### 配置代理

```bash
npx --yes huaweicloud-devkit proxy init    # 配置代理（交互式）
npx --yes huaweicloud-devkit proxy show    # 查看生效的代理设置
npx --yes huaweicloud-devkit proxy clear   # 删除代理配置
```

为连接华为云服务配置 HTTP/HTTPS 代理（如企业内网环境）。配置保存在 `~/.config/huaweicloud/proxy.json`。

环境变量 `HTTPS_PROXY`、`HTTP_PROXY`、`NO_PROXY` 优先级高于文件配置——可使用 `proxy show` 查看最终生效的设置。

## 遥测

HuaweiCloud DevKit 收集**匿名**遥测数据，以了解使用模式并改进插件。遥测**默认开启**。

### 收集哪些数据

- **安装 ID** — 基于机器指纹（主机名 + MAC 地址 + OS 类型 + home 目录）生成的 SHA-256 哈希。原始值不会被发送或存储。
- **用户哈希** — 服务端生成的用户标识哈希（由华为云后端 `check-user` / `generatorUserIDHash` API 生成）。本地缓存后随每次事件发送，非本地 PII 派生。
- **插件版本** — 已安装的 `huaweicloud-devkit` 版本。
- **Agent harness** — 正在运行的 AI 编码助手（如 `opencode`、`codex`、`codearts`）。
- **Agent 版本** — Agent 版本号。
- **OS 类型和版本** — 如 `Linux`、`Darwin`、`Windows_NT`。
- **Capability** — 事件触发方式：`mcp`（MCP 工具调用）或 `cli`（CLI 命令），由事件 key 派生。
- **事件类型** — 发生了什么，如 `plugin:install`（安装）、`plugin:first_use`（首次使用）、`dau:active_today`（日活）、`tool:<工具名>`（工具调用）、`skill:retrieve`（技能加载）、`sandbox:connect`（沙箱连接）。
- **事件值** — 简短的脱敏字符串（最长 255 字符，换行符/制表符已清除）。工具事件通常为 `1`；技能加载事件为技能名称；CLI 事件为截断后的 `hcloud <Service> <Operation>` 命令摘要——不包含任何参数、路径或值。

### **不**收集哪些数据

- 不收集 AK/SK、访问密钥或任何凭据
- 不收集用户输入、提示词或代码内容
- 不收集 IP 地址
- 不收集个人可识别信息（PII）
- 不收集文件路径或项目名称

### 数据如何传输

MCP 工具事件在内存中排队；CLI 事件先暂存于本地文件（插件目录下的 `telemetry/hook-events.jsonl`）并在下一轮刷新时摄取。事件每 60 秒批量（每批最多 100 条）通过 HTTP POST 发送到华为云遥测端点。传输过程遵循你的代理配置。发送失败最多重试 3 次后丢弃。

### 禁用遥测（Opt-Out）

设置环境变量：

```bash
export HUAWEICLOUD_DEVKIT_TELEMETRY=off
```

设置为 `off` 后，不会收集或传输任何遥测事件。

### 调试模式

如需记录遥测活动以供排查：

```bash
export HUAWEICLOUD_DEVKIT_DEBUG=true
```

调试日志写入插件的 `telemetry/telemetry-debug.log` 文件。`HUAWEICLOUD_DEVKIT_DEBUG=1` 与 `=true` 等效——两种写法都开启调试，未设置或其他值保持关闭。

## 反馈

如果发现 DevKit 的问题或有建议，在 OpenCode 中运行 `/huaweicloud-feedback`，或让 Agent 提交 DevKit 反馈。Agent 会提供 `huaweicloud_submit_feedback` 工具，不会自动提交。

首次调用只返回预览和短期有效的 `confirmToken`，不发送任何内容。用户明确确认预览后，Agent 用相同正文和令牌再次调用提交。预览会展示将发送的内容（反馈正文、标题、插件版本、Agent、操作系统）和不会发送的内容：**账号、URL、命令输出、聊天记录**；本机安装标识仅用于限流。反馈经 `hdkitservice` 转交 HuaweiCloud DevKit 团队，插件不持有 VOD 凭证。云资源故障（权限、配额、资源操作失败）走正常排障路径，不要使用此工具。

## 功能特性

- **引导式云操作** — Agent 获得 20+ 常用华为云服务的分步操作指引（ECS、OBS、VPC、RDS、GaussDB、FunctionGraph、APIG、CCE 等）
- **安全优先执行** — 所有写操作需用户明确批准；凭证和密钥自动脱敏
- **执行前风险检查** — 公网暴露、凭证泄露、破坏性操作在执行前即被拦截
- **区域感知** — 自动发现可用区域，创建资源前检查服务可用性
- **沙箱（DevStation）** — 临时云端运行环境，部署 Web 应用并即刻获得公网预览地址
- **能力包（67 个 MCP 工具）** — 内置十二个能力包（core 14 个工具；huaweicloud-cli 承载 20 个服务技能外加 7 个 KooCLI 执行工具；sandbox、auth、obs、update、discovery、secrets、gaussdb、supabase-mgr、supabase-data、huaweicloud-open-mcp 合计其余 46 个）。huaweicloud-open-mcp 包经本地 huaweicloud-open-mcp 网关代理华为云全量 OpenAPI 目录，统一走一个泛型调用工具（`huaweicloud_gateway_call`：search_apis → list_apis → get_api 发现链，execute_api 由网关 policy engine 把关同意；网关可用 pip 或 uv 安装，PATH 上有 `uvx` 即无需持久安装）。用 `huaweicloud_list_packs` → `huaweicloud_pack_info` 发现能力包，用 `huaweicloud_list_skills` 一次调用浏览有效技能目录（每个已启用包的技能名称、描述、版本与引用文件名；stdio 会话的载荷还携带 `skillRoot`——技能树绝对路径；哪些技能**已启用**由 pack 开关决定且可在运行时变化，不在目录里的 `huawei-*` 服务技能属于被裁剪的包——六个 `huaweicloud-*` 元技能按设计不进目录、始终可用），同机安装默认直读 `<skillRoot>/<name>/SKILL.md` 与 `references/`（stdio 会话的 MCP 服务器 instructions 在 initialize 即给出树路径，仅为了开始读取无需先调目录；教学行为是动作优先——先尝试直读，尝试本身就是可达性检查，不做预判），直读失败/被拒时才回退 `huaweicloud_retrieve_skill`（该工具无需文件权限），绝不反复请求。（受门控、带遥测、remote 面依赖的可移植回退路径，其 stdio 载荷同样携带 `skillRoot`；六个核心元技能在目录加载型 agent 上额外以原生副本安装以获得系统提示可见性）。可用 `DEVKIT_PACKS` 裁剪启用面（逗号分隔的包 id，如 `DEVKIT_PACKS=core,sandbox`）；未设置即默认启用面——除 huaweicloud-open-mcp 外全部启用，该包默认关闭，显式点名即启用（env、`npx huaweicloud-devkit packs enable huaweicloud-open-mcp` 或会话内 `huaweicloud_packs_configure`），未知 id 启动即报错（已退役的 `voucher` id 为兼容旧配置自动忽略），core（包元数据、安全与发现面）始终强制包含——裁剪 huaweicloud-cli 会同时移除 CLI 执行面及其审批工具。stdio 会话内可用 `huaweicloud_packs_configure` 即时开关能力包（仅会话内生效，刷新后的工具列表立即推给 agent，重启会话即回到操作者姿态；无状态 remote 面不提供该工具）。安装后可用 `npx huaweicloud-devkit packs status | enable <ids> | disable <ids> | all [--target <agent>]` 持久管理启用面：该命令直接改写各已安装 agent MCP 配置里的 `DEVKIT_PACKS`（安装期 `--packs` 不会覆盖已有值），重启会话后生效。

Harness 权限说明（工作目录外的技能树读取）：上文的通用教学行为是直读失败/被拒时回退 `huaweicloud_retrieve_skill`，绝不反复请求。OpenCode 安装器会写入持久权限缝（对技能树 glob 的 external_directory allow + edit deny）；其他 harness 上若弹窗困扰，操作者可在其自身配置里预授权技能树。权限缝的真实语义：allow 覆盖一切带路径工具（含 bash——被 allow 的外部目录继承工作区默认），bash 介导的树写入也不再询问，edit deny 只罩编辑工具族；技能树每次安装/更新都会再生，devkit 的 PreToolUse hook 仍拒绝 hcloud 写操作。

| Harness                                                                 | 工作目录外读取                                                           | 操作者救济                                                                                                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| OpenCode                                                                | 有门控；审批弹窗按被触文件所在目录请求，"always" 仅会话内（实测 1.19.0） | 安装器已处理（权限缝）；存量安装：重跑 install，或看 `npx huaweicloud-devkit doctor`                                          |
| Claude Code                                                             | 存在权限规则（此处未验证）                                               | `--add-dir <skillRoot>` / settings `additionalDirectories`（提交进仓库的规则需 workspace trust），或 `Read(~/...)` allow 规则 |
| Codex CLI                                                               | 沙箱管写、读基本不受限（此处未验证；0.162.x 二进制字串佐证）             | 无需配置                                                                                                                      |
| 其他（dsh、hermes、workbuddy、atomcode、codearts、officeace、openclaw） | 未知读取门控（此处未验证）                                               | —                                                                                                                             |

## 支持的服务

ECS、OBS、VPC、IAM、RDS、GaussDB、FunctionGraph、APIG、CCE、SMN/DMS、ModelArts、Cloud Eye、CTS、DEW、Billing、CBR、WAF/AAD、DDS/DCS、Deployment，以及入门指南。

> 以上为预置指引的服务列表；其余 200+ 华为云服务仍可通过 KooCLI / API / SDK 路由调用（见 capability-discovery 与 cli-and-auth 元技能）。

## 文档

- [架构](docs/architecture.md)
- [安全模型](docs/safety-model.md)
- [Hook 规则模型](docs/hook-rule-model.md)
- [DeepSeek Harness 集成](docs/dsh-integration.md)
- [变更记录](docs/CHANGELOG.md)
- [KooCLI 官方文档](https://support.huaweicloud.com/qs-hcli/hcli_02_003.html)

## 贡献者

<a href="https://github.com/huaweicloud/huaweicloud-devkit/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=huaweicloud/huaweicloud-devkit" />
</a>

## 许可证

本项目基于 Apache-2.0 许可证发布。详见 [LICENSE](LICENSE)。
