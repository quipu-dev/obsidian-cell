# Cell 契约（obsidian-cell）

白皮书记录性质（[`docs/whitepaper.md`](whitepaper.md)）；本文件记录这个实现的运行契约：一个 Obsidian 插件目录就是一个细胞（可复制闭包），能在 Obsidian 里热替换自己的源码。具体决定的记录在 [`docs/adr/`](adr/README.md)；能力地图在 `catalog/`。

## 目录

一个 cell = 一个 Obsidian 插件目录 = 一个可复制闭包。布局（`<plugin-id>` 即 `manifest.id`）：

```
<vault>/
├── .obsidian/plugins/<plugin-id>/      ← 闭包（本目录；可复制、可进 git、可当模板）
│   ├── manifest.json / agent.json      ← 身份（铸造后不变）
│   ├── main.js                         ← 适配层 / 启动层：注册视图/命令/设置、解析路径、注入 ctx、编排 apply
│   ├── src/                            ← tokens.css、boot.js、host/、shell/、stage/
│   ├── catalog/ docs/ tools/           ← 能力地图、文档、开发与验收脚本
│   └── AGENTS.md / README.md
├── .softlet/                           ← 整个目录被 git 与同步 ignore
│   └── <plugin-id>/
│       ├── sessions/<id>/session.jsonl ← 会话记忆（header + {type,seq,time,data}，只增不改）
│       ├── sessions/current            ← 当前会话 id（一行文本）
│       ├── jobs/*.log                  ← 后台任务完整日志
│       ├── attachments/                ← 图片附件（sha256 内容寻址、不可变）
│       ├── generations/<n>/src/        ← 生效源码的代级快照（保留最近 3 代）
│       ├── run.json                    ← 活性与代号心跳（由 main.js 写）
│       └── host-state.json             ← 上次生效的源码摘要、启动层摘要、代号
└── 笔记/…                              ← 用户数据，不是任何 cell 的闭包
```

- 机器级配置在 `<home>/.config/softlet/`（`models.json` / `settings.json` / `credentials.env`）；`config.json`（可选，gitignored）是本 cell 的完整 model pin。这些都不在闭包里。
- 不可改的基底：Obsidian 桌面版（Electron，渲染进程内嵌 Node）与上面的机器级配置；闭包里没有 `node_modules`、没有构建步骤。
- 具体文件清单看目录本身（`ls`）。

## 清单

`manifest.json`（Obsidian 插件清单）：

| 字段 | 说明 |
|---|---|
| `id` | 插件 id：`softlet-<agent.id 前 8 位>`；与 `main.js` 的 `PLUGIN_ID` 一致；铸造后不变 |
| `name` / `version` / `minAppVersion` / `description` / `author` | Obsidian 的清单字段；`version` 只是插件版本，不参与逻辑 |
| `isDesktopOnly` | `true`（依赖 Node 能力） |

`agent.json`（细胞清单）：

| 字段 | 必填 | 含义 |
|---|---|---|
| `format` | 是 | 清单格式 id：`01M9WJKG022D2QB71QA3JEESPX`；只做相等比较，不比较新旧；字段词表变化铸新 id |
| `id` | 是 | 细胞身份：小写 UUID v4 |
| `name` | 是 | 易变标签：可重复、可修改；不是身份 |
| `runtime.entry` | 是 | 入口，相对细胞根：`main.js` |

没有 `version` / `core.hash` / `lineage` / 来源字段：身份是随机标识，版本与谱系不属于细胞。

身份保护：`write` / `edit` 对 `manifest.json`、`agent.json` 的 `id` 改写（值不同）会被工具拒绝；身份只在铸造（`tools/cell-new.js`）或安装时确定。`tools/cell-check.js` 检查必需文件、上面两节的字段一致（含 `manifest.id == softlet-<agent.id 前 8 位>`、`main.js` 的 `PLUGIN_ID`）、语法、边界与 catalog description。

## 本地配置

模型与密钥是这台机器上的选择，不是软件的一部分。三层解析（与 node 宿主同一契约）：

| 位置 | 内容 |
|---|---|
| `<home>/.config/softlet/models.json` | 服务目录：`providers.*` 的 `baseURL`、`apiKeyEnv`、可选 `sessionHeader`、`models` 元数据；不含密钥 |
| `<home>/.config/softlet/settings.json` | 机器默认：`defaultProvider` / `defaultModel` / `defaultThinkingLevel` |
| `<cell>/config.json`（gitignored） | 可选的完整 `model` pin |

- 解析顺序：代码默认（官方）← 机器默认 ← cell 的 `config.json.model`。没有 `model` 的 cell 跟随机器默认；有 `model` 就是 pin，必须带 `baseURL` 与 `model`（非官方还要 `apiKeyEnv`），半截的 profile 视为错误，不拿默认值补。`settings.json` 存在但选不到 provider/model 时 fail closed：聊天禁用、报出原因，不回落到官方端点。
- 密钥按 profile 的 `apiKeyEnv` 取：同名环境变量优先，再看 `credentials.env`（`SOFTLET_CONFIG_HOME` 可覆盖配置目录，`SOFTLET_CREDENTIALS` 可覆盖密钥文件）；只有官方端点且没写 `apiKeyEnv` 时用 `DEEPSEEK_API_KEY`。
- provider 的 `sessionHeader` 指定把会话 id 放进哪个请求头；模型元数据的 `inputModalities` 不含 `image` 就是纯文本路由（附件收稳定占位文本）；`contextWindow` 未声明就不给上下文占用率。
- 写回（设置 tab 的表单与设置页按钮）：`writeCellModelPin` 写本 cell 完整 pin、`clearCellModelPin` 删 pin（恢复跟随机器默认）、`writeMachineSettings` 写机器默认；都是原子写（临时文件 + rename）。写完调用 `refreshConfig` 重读并通知界面。

实现：`src/host/config.js`、`src/shell/settings.js`；能力条目 [`catalog/models.md`](../catalog/models.md)。

## 运行：加载、apply 与回滚

- Obsidian 的 `onload` 注册两个视图（`<plugin-id>-stage`、`<plugin-id>-shell`）、命令与设置页，不连模型。`cellDir` 是插件目录（`manifest.dir` 或 `.obsidian/plugins/<plugin-id>`），`dataDir` 是 `<vault>/.softlet/<plugin-id>`；首次载入 `src/boot.js` 建 `Cell`。
- `apply` 的校验（`main.js` 的 `prepareApply()`）：比 `src/**/*.js|css` 摘要（未变 → `unchanged`，不换代码）→ `vm.Script` 逐个语法解析 → `manifest.json` / `agent.json` 是合法 JSON → `src/host/boundary.js` 的 stage/shell 边界检查。
- `apply` 的热替换（`swap()`）：清本目录的 require 缓存（符号链接同时认 realpath 前缀）→ require 新 `src/boot.js` 建新 `Cell` 并等 `init` 完成 → 换上新 Cell、重挂所有打开的视图。任一步失败恢复缓存快照与旧 Cell，旧代码继续服务，错误回到模型上下文。
- 交接（ADR-58CDW4X1）：`apply` 工具带 `handoff`，回合循环写 `turn/end {status:"interrupted", reason:"reload"}` 并调 `host.swap()`；新 `Cell` 的 `init` 看到该边界 → 追加 silent notice + `turn/resume`，续跑同一回合（不重发 prompt）。
- 回滚：每次成功加载/热替换把生效的 `src/` 快照到 `<dataDir>/generations/<n>/src/`（保留最近 3 代）。`rollback()` 是用户动作（命令「回滚到上一代源码」/设置按钮，不是模型工具）：用较早一代覆盖 `src/` 并走正常热替换；回合运行中拒绝。
- 启动层 `main.js` 不可热换：它的摘要单独记录，`apply` 发现它变了会返回 `bootChanged: true` 并提示重新启用插件。
- 活性与持久状态：`run.json` 心跳（每 5 秒；字段与 stale 判据见 [`catalog/runtime-status.md`](../catalog/runtime-status.md)）；`host-state.json` 记上次生效的源码摘要、启动层摘要与当前代号。
- 没有端口、HTTP 接口、构建步骤或文件监听；外部读文件看 `run.json` 与 `sessions/`。

决策见 [`docs/adr/`](adr/README.md)（例如 ADR-J75MM29T、ADR-58CDW4X1）；能力条目 [`catalog/apply.md`](../catalog/apply.md)。

## 提示词与上下文块

- 系统提示词只放元规则，会话首次运行时冻结成一条 `session/prompt` 记录（之后每轮原样重发）：开头一句角色说明 + `<context_blocks>`（怎么读命名块）+ `<rules>`（通用工作规矩）。它不提细胞名字、根目录、工具或 `AGENTS.md`，同一实现的两个 cell 冻结出逐字节相同的提示词（`src/host/prompt.js`）。
- 会变的东西进上下文块：会话首条消息之前装载三块，各是一条 `message/context` 记录（`data.block` / `text` / `mode` / `digest` / `names?`），投影成 `user` 消息原样发给模型：

| 块 | 内容 |
|---|---|
| `cell_identity` | 名字、细胞 id 与插件 id、根目录、vault、记忆目录、入口、源码分区、界面二分、目录契约 |
| `project_instructions` | 机器级 `<home>/.config/softlet/AGENTS.md` 与 cell 的 `AGENTS.md`，机器级在前、本细胞在后（`<softlet:machine path>` / `<softlet:cell path>`）；两个文件都不存在时整块省略；每个文件有大小上限 |
| `tool_catalog` | 每个工具一行要点 + 去重后的全部使用规矩；记录 `names`（工具名集合） |

- 每个块正文以「以下是本会话的最新一份……」开头；同名块以最后一份为准，装载只判断会话里有没有这个名字（旧会话在下一轮自然补齐）。
- 之后每次请求前比正文摘要：变了就追加一条 `<softlet:update kind="…">`（`mode: "update"`），正文开头写集合变化摘要（新增 / 移除，工具目录用 `names` 比），搭这一趟请求送达；同一份内容只发一次。
- 后台任务结束写 `message/context { block: "job", mode: "event" }`（正文包 `<softlet:event kind="job">`），不淘汰同名块；有 `job wait` 等待者的任务不重复通知。
- 转录投影（`src/shell/turns.js`）把最后一条 `session/prompt` 投影成最前面的 `system_prompt` 上下文块，装载回合显示四块；上下文行标题与 node 宿主转录一致（`X已装载 / X已更新 / X已结束`，系统提示词一行）。
- `message/notice` 可带 `silent: true`（热替换续跑的 notice 用）：读者看得见，模型上下文不送。

能力条目：[`catalog/context-blocks.md`](../catalog/context-blocks.md)；记录词表见 [`catalog/sessions.md`](../catalog/sessions.md)。

## 会话与记忆

- 位置：`<vault>/.softlet/<plugin-id>/sessions/<id>/session.jsonl` 与 `sessions/current`；附件在 `attachments/`（内容寻址、不可变，见 [`catalog/attachments.md`](../catalog/attachments.md)）。
- 文件格式与 node 宿主同一份（ADR-J3H5GZZD；`@softlet/session` 的格式 id `01M9G0FKZQBHMSQ8QB0W9TFJ1C`）：首行 header `{type:"session", format, id, instanceId, createdAt}`，其后每条 `{type, seq, time, data}`，只增不改；词表见 [`catalog/sessions.md`](../catalog/sessions.md)。
- `session/prompt` 冻结系统提示词（会话里没有则新 `Cell` 的 `init` 补写）；第一回合写 `session/title`（取第一句用户输入），改名追加新的 `session/title`。
- 回合：`turn/start`（带 `text?` / `images?`）开，`message/*`、`tool/*`、`assistant/partial`（流式草稿，最多每 400ms 一条）归它，`turn/end` 关；每次请求前写 `turn/request {turnId, seqs}`，`seqs` 记下这一趟带走的插话。
- 插话：`message/user` 带 `steer: true`；模型下一次请求前以 `<softlet:interjection>` 送达；`turn/request.seqs` 是「这句话被读到」的凭据。
- 停止是暂停：`turn/end {status:"interrupted", reason:"user"}`；「继续」写 `turn/resume {mode:"manual"}` 续跑同一回合。崩溃/卸载留下的未闭合回合在下次 `init` 被补 `turn/interrupt {reason:"crash"}`（未配对的工具调用补一条「结果未知」的工具结果）并 `turn/resume auto`；热替换交接（`reason:"reload"`）同样续跑，notice 带 `silent`。
- 没有被任何 `turn/request` 带走的插话留在记录里（`viewModel.pendingSteerSeqs`），界面标「本轮未读到」。
- 历史 `message/assistant.reasoning` 随请求回传：同模型产生的作为 `reasoning_content` 发出，跨模型的丢弃（ADR-YNP3AJWQ）；模型规则见 [`catalog/models.md`](../catalog/models.md)。

## 工具与边界

- 工具面：`read` / `write` / `edit` / `shell` / `job` / `apply`（`src/host/tools.js` 的 `TOOL_PROMPTS`）。相对路径从插件根算起，绝对路径原样使用；边界是 OS 权限。`manifest.json` / `agent.json` 的 id 受写保护。
- `shell` / `job` 用 `/bin/bash -lc`、进程组隔离；任务归适配层持有（跨 apply 存活），日志在 `<dataDir>/jobs/`；`shell` 超过前台预算转入后台并返回 job id。
- 附件：`Cell.admitAttachment` 准入（PNG / JPEG / GIF / WebP，尺寸与体积上限在 `attachments.js`）；引用写进 `message/user` 的 `images`；请求装配转 parts（`image_url`），纯文本路由收占位文本。
- stage / shell 二分且单向隔离（ADR-491XW1PQ），由 `src/host/boundary.js` 检查（apply 时与 `tools/check-boundary.js` 同一份）：`src/stage/` 与 `src/shell/` 互不 require、也不 require `src/host/` 内部模块；样式只消费 `src/tokens.css` 的 `--cell-*`。
- 能力条目：[`catalog/self-tools.md`](../catalog/self-tools.md)、[`catalog/stage-page.md`](../catalog/stage-page.md)、[`catalog/shell-panel.md`](../catalog/shell-panel.md)。

## 复制与自举

- 复制文件夹就是复制细胞。`tools/cell-new.js` 从模板（默认本目录）铸新 cell：复制闭包（跳过 `.git`、`node_modules`、`data`、`.softlet`、`dist`、`.tmp`、`tmp`、`config.json`、`coverage` 与 `*.log`）→ 铸新 `agent.id`（UUID v4）与 `manifest.id`（`softlet-<id 前 8>`）→ 改 `main.js` 的 `PLUGIN_ID` 与文本里的旧身份 → 可选 `git init` 基线提交 → 契约检查 → 可选安装进 vault 的 `.obsidian/plugins/`（默认相对符号链接，`--copy` 复制目录）。新 cell 与模板平级，不记录谱系。
- 安装：目录放进（或符号链接到）`<vault>/.obsidian/plugins/<plugin-id>/`，在 Obsidian 设置里启用；vault 的 `.gitignore` 加 `.softlet/`。
- 脱离：`tools/cell-detach.js <newVaultDir>` 把闭包复制成独立 vault 的插件目录（不带记忆、同身份），并校验文本里不再出现源路径。
- 多 cell：同一 vault 可有多个 cell 插件（各自 manifest id 与记忆目录）；互不 require、不共享状态文件。
- 能力迁移见 [`docs/horizontal-migration.md`](horizontal-migration.md)。

### 换格式与重铸

会话词表或闭包形状有破坏性变化（换了会话格式、改了记忆布局、`main.js` 启动层变了）时，**不迁移旧会话**：

1. 删掉实验区的实例：测试 vault 里的插件目录（符号链接或副本）与它们的记忆目录 `<vault>/.softlet/<plugin-id>/`；
2. 用 `tools/cell-new.js` 从种子重新铸（`--vault <vault>` 默认装符号链接进 `.obsidian/plugins/`）——peer 得到新 id 与新记忆目录；
3. 种子本体装进测试 vault 的方式是符号链接（`ln -s <种子目录> <vault>/.obsidian/plugins/<plugin-id>`）；重新启用插件或重开测试 vault 即可，不需要旧记忆。

真实 vault 里的 cell 有自己的更新与记忆，不在这条流程里；它的旧会话同样不迁移（格式变了 `openSession` 会拒绝，检查器照常只读显示）。

## 限制与边界

- 启动层 `main.js`（与 Obsidian 的 Plugin 类）不可热换：改它要重新启用插件；`apply` 以 `bootChanged` 提示。
- 插件加载失败时细胞内的 agent 循环不可用：恢复靠外部读源码与日志修好（或 `git checkout -- <file>` 回到基线）后重新启用——这是细胞的外部修复通道。
- `vm.Script` 语法检查在渲染进程可能触发 Node 的 deprecation 警告；Electron 若移除 `vm`，要换校验实现（ADR-E6KJZ7S5）。
- 渲染进程的 `fetch` 受 CORS 限制；模型请求走 Node `http`/`https`（ADR-9CB7DXM8）。
- `shell` / `job` 以当前 OS 用户权限运行，没有沙箱；模型读到的 vault 笔记内容也会进入上下文。
- 不搬 node 宿主的 HTTP 端口、`/api/*`、SSE、`/api/restart`、`/health` 与契约接口、`dist/` 构建、`start.js` 启动器与多实例端口管理：Obsidian 宿主与适配层承担对应角色（ADR-5NZFNEY8）。

## 验证

- `node tools/cell-check.js`：必需文件、清单/身份一致、语法、边界、catalog description。
- `node tools/check-boundary.js`：stage / shell 边界（apply 同一份实现）。
- `node tools/shell-test.js`：外壳纯函数与转录渲染（离线，DOM stub）。
- `node tools/smoke.js`：离线冒烟（stub 模型；真实回合、上下文块、插话、附件、event、续跑）。
- `node tools/adr-check.js`：决策记录的身份与引用（`docs/adr/`）。

覆盖范围与命令说明见 [`catalog/dev-tools.md`](../catalog/dev-tools.md)。
