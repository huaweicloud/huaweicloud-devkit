# Issue #1243 — `status` / `doctor` 区分「可选能力未启用」与「安装残缺」

## 背景

用户在 OpenCode 1.19.2 上安装 DevKit 2.0.2 后执行 `status --target opencode`，摘要显示
「部分安装: OpenCode」，详情行 `Shell safety gate: Not installed`，容易让用户误判为安装失败。
实际情况是：OpenCode 低于 2.0.0 时安装器**主动跳过** shell safety gate（可选能力），核心安装完全正常。

## 根因（代码级）

`plugins/huaweicloud-core/src/setup-cli.mjs` 的 `cmdStatus()` 在拿到各 agent 状态函数的
**文本输出**后，用两条正则二次推断安装状态：

```js
const hasInstalled = /Installed/.test(plain);
const hasMissing = /Not installed|not found/i.test(plain);
const state = hasInstalled && hasMissing ? 'partial' : ...;
```

该判定只看「出现过 `Not installed` 字样」，不区分：

1. **核心组件真实缺失** — 例如 MCP Server 未安装，安装残缺；
2. **可选能力因版本门槛被主动跳过** — 例如 OpenCode < 2.0.0 时的 shell safety gate，属预期行为。

任一可选行显示 `Not installed`，整个 agent 就被归入 `partial`。

## 目标

| 目标           | 说明                                                                    |
| -------------- | ----------------------------------------------------------------------- |
| 结构化状态模型 | 状态行改为带显式状态的条目（entry），归类读数据而不是回读文本           |
| 三种语义       | 「已安装（完整）」/「已安装（可选能力未启用）」/「未安装」              |
| 不计入部分安装 | 版本门槛导致的跳过不再让 agent 落入「部分安装」                         |
| 原因与升级建议 | 详情行与 `doctor` 输出跳过原因、最低版本（OpenCode >= 2.0.0）与升级建议 |
| 不改行为       | 安装时机、安装产物、版本门槛判定一律不变                                |

## 非目标

- 不实现 / 移植 shell safety gate 本体（该能力在其所属代码线已存在，本 issue 只改状态展示语义）。
- 不改动任何 agent 的安装 / 更新 / 卸载逻辑与落盘产物。
- 不改动其余 agent 的展示文案与顺序（除新增可选能力行）。

## 需求条目

### R1 结构化状态模型

- 每个状态行是 `{ label, required, state, ... }` 条目；`state ∈ {installed, missing, skipped, info}`。
- `required: true` 为核心安装契约条目，`required: false` 为可选能力条目。
- `info` 条目（路径、配置有无等）只渲染，不参与归类——与旧行为一致（`Not configured` 等文案此前也不计入缺失）。
- `cmdStatus()` 不再用正则回读文本，直接消费条目。

### R2 归类规则

| 条目情况                                       | agent 状态           | 摘要文案                      |
| ---------------------------------------------- | -------------------- | ----------------------------- |
| 核心条目全部 `installed`，无可选跳过           | `installed`          | `已安装: …`                   |
| 核心条目全部 `installed`，存在可选 `skipped`   | `installed-optional` | `已安装（可选能力未启用）: …` |
| 存在核心条目 `missing`（部分）                 | `partial`            | `部分安装: …`                 |
| 存在可选能力 `missing`（已声明但缺失，非跳过） | `partial`            | `部分安装: …`                 |
| 核心条目全部 `missing`                         | `not`                | `未安装: …`                   |
| 无可归类条目                                   | `unknown`            | 不列入摘要（与旧行为一致）    |

分组顺序：`installed → installed-optional → partial → unknown → not`（健康在前、缺失在后）。

### R3 详情行（status）

跳过项渲染为一行，保留「Not installed」以兼容既有视觉，并附加跳过语义：

```
  Shell safety gate: Not installed（可选能力未启用；原因：OpenCode 1.19.2 低于最低版本 2.0.0，
  安装器已主动跳过，核心安装未受影响；建议：升级 OpenCode 到 >= 2.0.0 后重新执行
  npx huaweicloud-devkit install --target opencode）
```

必须含：跳过原因、最低版本 `>= 2.0.0`、升级建议。无法确认版本时原因改为「无法确认 OpenCode 版本（最低要求 2.0.0）」。

### R4 doctor

- 可选能力 `skipped` → 输出 `[SKIP]` 行，含标的能力名、最低版本、当前版本与升级建议，**不计入 FAIL**。
- 结果行在存在 skip 时追加 `<n> skip`。
- 真实缺失（MCP Server / Safety Policy / Skills 等）仍为 `[FAIL]`。

### R5 适用性护栏（避免把 dev 线变成误报源）

可选能力条目仅在下列条件产生：

- 宿主 agent 版本**无法确认或低于门槛** → 只要该 agent 的核心已存在，即报 `skipped`（真实且有益：用户确实无法启用该能力）；
- 宿主版本**达到门槛** → 仅当该代码线确实随包发布该能力适配器（payload 存在）时才检查其落盘状态；本代码线不发布该适配器时**不产生条目**，输出与此前完全一致（OpenCode >= 2.0.0 无回归）。

核心未安装的 agent 不输出可选能力行（避免噪声）。

## 验收标准（对应 Issue 正文 5 项）

| #   | 验收                                                                       | 覆盖方式                                       |
| --- | -------------------------------------------------------------------------- | ---------------------------------------------- |
| 1   | OpenCode 1.19.2 → 摘要为「已安装（可选能力未启用）」，不再笼统「部分安装」 | e2e：假 HOME + 假 `opencode` 1.19.2            |
| 2   | 详情行含跳过原因、最低版本 `>= 2.0.0` 与升级建议                           | e2e 文本断言 + 模型单测                        |
| 3   | OpenCode >= 2.0.0 完整安装 → 仍为「已安装」，无回归                        | e2e：假 `opencode` 2.0.0 + 完整产物            |
| 4   | 真实缺失（MCP Server 未安装）仍判「部分安装 / 未安装」                     | e2e：缺失产物两类断言                          |
| 5   | `doctor` 对跳过项给原因与升级建议，不计 FAIL                               | e2e：`[SKIP]` 行 + 结果行；真实缺失仍 `[FAIL]` |

## 兼容性

- 既有 `status` 行的排版、颜色、缩进、顺序保持不变；仅新增可选能力行与摘要新分组。
- `stateOrder` 常量由 4 档扩为 5 档（新增 `installed-optional`），`test/structure.test.mjs` 同步更新。
- 新增模块 `plugins/huaweicloud-core/src/status-model.mjs`，随 `src/` 目录一并分发，无需改打包脚本。
