# VOD 反馈上报接入（devkit 侧）

## 范围

只负责把用户主动发起的 DevKit 意见成功上报到 VOD，不处理 VOD 侧的分析、建单或状态回流。
插件不直连 VOD、不持有 VOD 凭证；所有请求经 hdkitservice 中继。

## 链路

```
MCP 工具 huaweicloud_submit_feedback
  → POST ${HDKITSERVICE_ENDPOINT}/feedback/voices
  → hdkitservice → VOD 正式 /external/voices/report
```

## 工具流程

1. 用户明确要求提交反馈，或 Agent 询问后用户同意。
2. 第一次调用只生成预览与 5 分钟有效的确认 token；不发送网络请求。
3. 用户确认后，带相同 `content`/`title`、`confirmToken`、`approvedByUser: true` 再次调用。
4. 服务端返回 `voiceId` / `sourceId` / `status`；`skipped` 表示幂等命中，仍是成功。

## 请求与上下文

- `content`：用户原话，1~2000 字；不拼接分析或上下文。
- `title`：用户可提供；缺省由插件生成 `[DevKit <版本>|<agent>|<OS>] <正文首行>`，≤128 字。
- 头：`X-Install-ID`（插件独立生成的 32 位小写 hex，仅用于限流）、`X-HW-Client-Version`、`X-HW-Agent`。
- 产品固定 `HuaweiCloud DevKit`，客户端不可指定。

## 配置

- 默认使用 `https://devkit.huaweicloud.com/rest/developer/server/hdkitservice/`。
- 测试环境通过 `HDKITSERVICE_ENDPOINT` 指向测试服务。
- 不存在的 VOD token/设备 ID/UA 绑定逻辑不在插件侧；这些由 hdkitservice 的正式 key 形态取代。

## 隐私

- 只在用户确认后发送；不自动采集。
- 不附加账号、URL、命令输出、聊天记录或凭据；反馈中的敏感信息由用户自行移除。
- 本地只保存反馈安装 ID（0600，`~/.huaweicloud-devkit/feedback/install-id`），用于限流。
- 插件侧不缓存 VOD token，也不保存反馈正文。
