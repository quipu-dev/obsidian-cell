# 设计：obsidian-cell

本文件记录形态决策、不显然的约束与边界。系统状态以代码、`AGENTS.md` 与 `README.md` 为准。

## 0. 形态

一个 cell = 一个 Obsidian 插件目录 = 一个可复制闭包：

```
<vault>/
├── .obsidian/plugins/<plugin-id>/      ← 闭包（= 本目录；可复制、可进 git、可当模板）
│   ├── manifest.json / agent.json      ← 身份：manifest.id / agent.id 铸造后不变
│   ├── main.js                         ← 薄适配层（启动层，几乎不改）：
│   │                                     注册视图/命令/设置、解析路径、注入 ctx、载入 src/、编排 apply
│   ├── src/
│   │   ├── tokens.css                  ← 唯一调色板定义处（映射 Obsidian 主题变量）
│   │   ├── boot.js                     ← 可变源码入口
│   │   ├── host/                       ← 宿主与协议：会话、模型、工具、任务、边界检查
│   │   ├── shell/                      ← harness 外壳：面板（对话/会话/任务/设置）
│   │   └── stage/                      ← 页面正文（默认空，agent 生长界面）
│   ├── catalog/ / docs/ / tools/       ← 能力地图、设计文档、开发与验收工具
│   ├── AGENTS.md / README.md
│   └── .gitignore                      ← config.json（本 cell 模型 pin，本地）
├── .softlet/                           ← 整个目录被 ignore
│   └── <plugin-id>/
│       ├── sessions/<id>/session.jsonl ← 会话记忆（header + {type,seq,time,data}，只增不改）
│       ├── sessions/current            ← 当前会话 id（一行文本）
│       ├── jobs/*.log                  ← 后台任务完整日志
│       ├── attachments/                ← 图片附件（sha256 内容寻址、不可变）
│       ├── generations/<n>/src/        ← 生效源码的代级快照（保留最近 3 代）
│       ├── run.json                    ← 活性与代号心跳（由 main.js 写）
│       └── host-state.json             ← 上次生效的源码摘要、启动层摘要、代号
└── 笔记/…                              ← 用户数据：cell 的输入输出，不是任何 cell 的闭包
```

不可改的基底：Obsidian 桌面版（Electron，渲染进程内嵌完整 Node 20）、`<home>/.config/softlet/` 的
模型目录 / 机器默认 / 密钥。闭包里没有 `node_modules`、没有构建步骤。

## 1. 已决定的问题

| 问题 | 决定 | 理由 |
|---|---|---|
| 多文件源码还是 bundle？ | **纯 CommonJS 多文件，无构建** | `createRequire` 直接从插件目录加载 `src/`；源码即运行代码，apply 不需要工具链，也没有产物体积 × N 的问题；模块间用相对 `require('./x.js')`，`obsidian` 模块由适配层作为对象传入（Node 的 require 不认识 `obsidian`） |
| 构建/自检子进程？ | **进程内**：`vm.Script` 语法校验 + 清 require 缓存后 require 自检 | 渲染进程里不能依赖系统 `node`；`ELECTRON_RUN_AS_NODE=1 process.execPath` 在 Obsidian 上会重入应用并崩溃；`shell` 工具仍可任意起子进程 |
| apply 是重载插件还是换代？ | **进程内模块换代**：清缓存 → require 新模块图 → 建新 Cell → init 通过才换 | 保留旧实例做运行期回滚（require 失败时恢复缓存，旧 Cell 继续服务）；不打断 Obsidian 视图；也不用 `disablePlugin/enablePlugin`（免 UI 抖动） |
| 自改生效与在途回合 | **交接 + 至多一次续跑** | 回合循环：tool result → `turn/end interrupted reload` → 适配层 swap → 新 Cell `init` 看到它，追加 notice + `turn/resume`，重新进入模型请求 |
| 记忆放哪 | `<vault>/.softlet/<plugin-id>/` | vault 内、被 git/同步 ignore、Obsidian 不索引点目录；闭包与实例状态分开；一个 ignore 点覆盖 N 个 cell |
| vault 访问 | 相对路径 = 闭包根；绝对路径任意；vault 路径写进 `cell_identity` 上下文块 | OS 权限是唯一边界 + 软约定；笔记是用户数据不是闭包 |
| 身份保护 | `manifest.json` / `agent.json` 的 `id` 字段写入会被工具拒绝 | 改 id 等于换个体/换安装；身份只在铸造/安装时确定 |
| 面板 UI | 纯 DOM + Obsidian `MarkdownRenderer`，不引 React/打包 | 零构建；markdown 原生渲染；样式由 `ctx.loadCss` 注入 `<style>`（`tokens.css` 与各自区域的 css），改样式 apply 即生效 |
| 模型请求 | Node `http`/`https` 手写 SSE，不用渲染进程 `fetch` | 渲染进程 fetch 会被 CORS preflight 挡掉（`app://obsidian.md`）；Node 请求无此限制 |
| 模型配置 | 完全沿用 `<home>/.config/softlet` 三层解析；cell 的 `config.json` 可选完整 pin | 与主 cell 同一契约；密钥永不进 vault；machine default 选不到时 fail closed |
| 提示词 | 系统提示词冻结成 `session/prompt`；身份/约定/工具目录各是一条 `message/context` 块（`data.block` + `mode load|update|event` + 正文 `digest` 判更新，替换时带集合变化摘要）；系统提示词本身投影成最前面的 `system_prompt` 上下文块 | 上下文变更追加记录而非重写前缀；块名与 node 宿主细胞一致 |
| 会话格式 | 与 node 宿主细胞同一个线格式（`@softlet/session` 的格式 id）：header 行 + `{type, seq, time, data}`；`sessions/<id>/session.jsonl` + `sessions/current` | 外部观测站（cellwright 的四视图会话检查器、指标与转录）读同一份文件，不再有第二个解析器；词表破坏性变更时铸新格式 id，旧会话不迁移 |
| 多 cell | 一个 cell 一个插件目录；不共享内核、不做管理器/加载器；注册项一律带 pluginId 前缀 | 复制目录即复制个体；跨 cell 只经 vault 数据耦合（同 vault 复制需铸新 id 与新记忆目录） |
| 分发 | 侧载：符号链接或复制目录到 `.obsidian/plugins/<id>/`；不进社区商店 | 商店升级会覆盖被自改过的源码，审核也不接受运行期改写并加载自身代码的形态 |
| 后台任务 | `JobService` 归适配层持有（跨 apply 存活）；被 wait 过的任务结算不重复通知模型 | 热替换不结束任务；未等待的任务结束时写 `<softlet:event kind="job">` |

## 2. 关键机制

### 2.1 启动（main.js）

- `onload` 只注册两个视图、命令与设置页，不连模型；`bootInitial` 清掉上一代插件留在 `require.cache`
  里的本目录模块（含符号链接的 realpath 前缀）后载入 `src/boot.js`，建 `Cell`，记录当前源码摘要与启动层摘要。
- 视图 `onOpen` → `mountView`：按视图类型 `require` `src/stage/App.js` 或 `src/shell/index.js`，用注入的 `ctx` 挂载；
  `onunload` 释放 cell、卸载自己打开着的视图。

### 2.2 apply

1. `hashSource()`：`src/**/*.js` 与 `src/**/*.css` 的 sha256；与上次摘要相同 → `unchanged`，不换代码。
2. `prepareApply()`：`vm.Script` 逐个解析 `src/**/*.js`；校验 `manifest.json`/`agent.json` 是合法 JSON；
   运行 `src/host/boundary.js` 的 stage/shell 边界检查。失败返回错误文本（作为 `apply` 工具结果回到模型
   上下文），运行中的代码不动。
3. 回合循环看到 `apply` 的 handoff 标记：写 `turn/end interrupted reload` → `host.swap()`：
   快照并清空本目录 require 缓存 → require 新 `boot.js` → 建新 Cell → `await cell.ready`；
   失败：清掉半载入的新模块、恢复缓存快照、扔回错误，旧循环继续（追加 notice + `turn/resume`）。
   成功：更新 `appliedHash`、dispose 旧 Cell、快照新代、用新模块重挂所有打开的视图。
4. 新 Cell `init` 看到最后一个边界是 `turn/end interrupted reload` → 追加 silent notice + `turn/resume`，
   重新进入模型请求；此时工具表与上下文块（`message/context:update`）都是新的。

启动层 `main.js` 的摘要单独记录；`apply` 发现它变了会带 `bootChanged: true`，提示热替换只换 `src/`，
启动层需重新启用插件才生效。

### 2.3 会话与恢复

记录类型与字段在 `src/host/session.js` 顶部注释（与 node 宿主细胞同一个会话格式）。启动时 `lastTurnBoundary()`：

- 最后边界是 `turn/start`/`turn/resume`（崩溃或插件卸载留下）→ 给未配对 tool call 补
  「结果未知」工具结果 → `turn/interrupt crash` → notice + `turn/resume` → 续跑；
- 最后边界是 `turn/end interrupted reload|crash` → notice（reload 带 `silent`，只给读者）+ `turn/resume` 续跑；
- 其它（done / user 停止 / error）不自动续跑。

停止（`stop()`）abort 当前请求，写 `turn/end interrupted user` + notice；停止或出错的回合可由
`continueTurn()` 手动继续：写 `turn/resume manual` 续跑同一回合（不重发 prompt）。

### 2.4 工具面

`read` / `write` / `edit` / `ls` / `shell` / `job` / `apply`（实现在 `src/host/tools.js`）。
相对路径从插件根（闭包）算起，绝对路径原样使用。`shell` 超过前台预算（60 秒）自动成为后台任务并返回
job id；尺寸上限与前台预算在同文件顶部常量。

### 2.5 交互与运维

- **插话（steer）**：`Cell.steer(text)` 在回合运行中追加 `message/user` 记录（`data.steer: true`），下一轮请求前清空队列并把
  它的 `seq` 写进 `turn/request` 的 `data.seqs`；投影时包成 `<softlet:interjection>`；`viewModel.pendingSteerSeqs`
  标出还没被任何请求读到的插话，界面标「插话 · 等待模型读到」。
- **会话管理**：`session/title` 记录支持改名；`deleteSession(id)` 删除单个（删当前会话时切到别的或新建）；
  会话 tab 按标题或 id 搜索、行内「⋯」菜单（复制 id / 改名 / 二次确认删除，当前会话不能删）。
- **转录按回合渲染**：`src/shell/turns.js` 把会话记录投影成回合（用户消息开一个回合；思考/工具/上下文/通知是过程行并聚成可折叠过程块，`session/prompt` 投影成最前面的 `system_prompt` 块、装载回合因此是四块；模型文本与读到的插话是气泡把过程区分隔开）；`transcript.js` 按稳定 key 与内容签名增量对账，折叠状态存 `sessionStorage`，运行中的回合用整秒计时；新内容只在读者停在底部时跟随。工具行展开用 `tool-view.js` 按语义分段。
- **用量底栏**：`src/shell/usage.js` 从 `usage` 记录折叠出上下文占用、缓存命中率与会话累计 token；底栏点击展开明细。
- **任务 tab**：`jobs.js`（纯函数：标签/排序/时长/状态词）+ `jobs-pane.js`（名册、日志尾巴轮询、停止与清空）；数据来自 `ctx.jobs`（`main.js` 注入 `plugin.jobs`）。
- **图片附件**：`src/host/attachments.js` 的 `AttachmentStore`（`<dataDir>/attachments/`，`sha256:<hex>` 内容寻址、不可变）；引用 `{id, mediaType, bytes, width, height, name?}` 写进 `message/user` 的 `data.images`；`buildMessages` 把它转成 parts 数组（纯文本路由收稳定占位文本）；界面支持粘贴/拖入并在气泡与插话里画缩略图。见 `catalog/attachments.md`。
- **模型设置可写**：`src/host/config.js` 提供 `catalogForUi` / `writeCellModelPin` / `clearCellModelPin` /
  `writeMachineSettings`；设置 tab 的模型表单可在「本 cell 固定」（写 `config.json` 完整 pin）与
  「跟随机器默认」之间切换，也可把选择写为机器默认；保存后 `Cell.refreshConfig()` 重读并通知界面。
  另显示最近用量（`usage` 记录）与上下文窗口。
- **代级快照与回滚**：每次成功加载/热替换把生效的 `src/` 快照到 `dataDir/generations/<n>/`（保留最近 3 代）；
  命令「回滚到上一代源码」与设置按钮调用 `rollback()`（用户动作，不是模型工具）：用更早一代覆盖 `src/` 并走正常
  热替换。`generationInfo()` 报告当前代与保留代，设置页显示并据此禁用按钮。

### 2.6 换格式与重铸（标准流程）

会话词表或闭包形状有破坏性变化（换了会话格式、改了记忆布局、`main.js` 启动层变了）时，**不迁移旧会话**：

1. 删掉实验区的实例：测试 vault 里的插件目录（符号链接或副本）与它们的记忆目录 `<vault>/.softlet/<plugin-id>/`；
2. 用 `tools/cell-new.js` 从种子重新铸（`--vault <vault>` 默认装符号链接进 `.obsidian/plugins/`）——peer 得到
   新 id 与新记忆目录；
3. 种子本体装进测试 vault 的方式是符号链接（`ln -s <种子目录> <vault>/.obsidian/plugins/<plugin-id>`）；
   重新启用插件或重开测试 vault 即可，不需要旧记忆。

真实 vault 里的 cell 有自己的更新与记忆，不在这条流程里；它的旧会话同样不迁移（格式变了 `openSession`
会拒绝，检查器照常只读显示）。

### 2.7 开发与验收工具（tools/）

- `cell-new.js`：从模板 cell 复制闭包（跳过 `.git`、记忆、`config.json`）→ 铸新 cell UUID 与
  `pluginId = softlet-<id 前 8 位>` → 改 `manifest.json` / `agent.json` / `main.js` 的 `PLUGIN_ID` →
  替换文档与 stage 展示名里的旧身份 → `git init` 基线提交 → 契约检查 →（`--vault`）安装进
  `.obsidian/plugins/`（默认相对符号链接，`--copy` 复制目录）并确保 vault 的 `.gitignore` 有 `.softlet/`。
- `cell-check.js`：必需文件、身份一致（`manifest.id == softlet-<agent.id 前 8 位>`、`main.js` 的 `PLUGIN_ID`）、
  所有 JS 语法、stage/shell 边界、catalog description；`--live` 经 CDP 验证插件已加载、`loadError` 为空、cell 就绪。
- `cell-detach.js`：把 cell 复制成新 vault 的插件目录（保留同一身份、不带记忆），校验契约并确认文本里
  不再出现源路径，证明脱离源位置能活。
- `smoke.js`：无 Obsidian 的离线冒烟（本地 stub `/chat/completions` 服务器 + 临时 cell 副本 + 环境变量
  指向临时 `SOFTLET_CONFIG_HOME`）：真实回合调用 `ls` 工具、上下文块（最新声明、machine/cell 标签、
  工具目录 names 与 change）、会话文件是 node 宿主格式、回合中插话送达、后台任务 event 记录、
  崩溃未闭合回合续跑、停止后手动继续、热替换续跑 notice 为 silent。
- `check-boundary.js`：单独的 stage/shell 边界检查（与 `apply` 同一份实现）。

## 3. stage 与 shell 二分

宿主差异：Obsidian 给插件的是 `ItemView.contentEl`（面板），没有文档页面；主题由宿主提供；面板窄。
因此“浮层盖在页面上”改写成 **两个视图 + 两个源码区**：

| 概念 | 视图 type | 源码 | 默认位置 | 归谁 |
|---|---|---|---|---|
| 页面（stage） | `<plugin-id>-stage` | `src/stage/App.js` + `stage.css` | 主工作区新 tab | 这个细胞自己的正文，默认空，agent 长功能的主要改动面 |
| 面板（shell） | `<plugin-id>-shell` | `src/shell/{index,turns,transcript,tool-view,usage,jobs,jobs-pane,sessions,settings}.js` + `shell.css` | 右侧栏（没有则主区） | harness 外壳：对话/会话/任务/设置、状态、banner |

- 词表：用户说「页面」指 stage；说「面板 / 浮层 / tab」指 shell。stage 不放 harness 自述。
- 依赖单向且互不依赖：`stage` ↛ `shell`，`shell` ↛ `stage`，两者都 ↛ `src/host/` 内部模块；
  界面只能依赖 Node 内置模块与注入的 `ctx`（`cell`/`viewModel`/`subscribe`/`sendUser`/`stop`/`steer`/
  `continueTurn`/会话管理/`openView`/`loadCss`/`notice`）。
- 主题：`src/tokens.css` 是唯一调色板定义处，把 Obsidian 的 `--background-*` / `--text-*` 映射成 `--cell-*`；
  `shell.css` / `stage.css` 只 `var(--cell-*)`，不得出现 `:root` 或自定义变量。
- 边界是机器可检查的契约：`src/host/boundary.js` 在 `apply` 的 `prepareApply` 阶段运行（违规即拒绝，
  错误回到模型上下文）；同一份实现可离线跑 `node tools/check-boundary.js`。
- 视图生命周期：两个视图共享同一个 `Cell`（适配层单例）；`views: Map<view, {kind, unmount}>`；
  `apply` 换代成功后用新模块图重挂所有打开的视图；`ctx` 用 getter 读 `plugin.cell`，不会拿到已 dispose 的旧 Cell。
- 设置页在 Obsidian 插件设置里复用 `shell/settings.js` 的 `renderSettingsTab`（同一份信息与操作）。

## 4. 限制与边界

- `main.js`（适配层 / 启动层）与 Obsidian 加载的 Plugin 类不可热换：改它要重新启用插件；`apply` 会以
  `bootChanged` 提示。
- 插件加载失败时插件内的 agent loop 不可用：恢复靠外部读源码与日志修好（或 `git checkout -- <file>` 回到基线）
  后重新启用。这是 cell 的“外部修复通道”。
- `vm.Script` 语法检查在渲染进程会触发 Node 的 deprecated 警告；后续 Electron 若移除 `vm`，需要换语法检查实现。
- 渲染进程 `fetch` 受 CORS 限制，模型请求与工具中的网络能力走 Node 模块或子进程。
- `shell` / `job` 以当前 OS 用户权限运行，没有沙箱；模型读到的 vault 笔记内容也会进入上下文。
- 不搬主仓的 HTTP 端口、`/api/*`、SSE、`/api/restart`、`/health` 与契约接口、`dist/` 构建、`start.js` 启动器、
  多实例端口管理：宿主（Obsidian）与适配层承担对应角色。
