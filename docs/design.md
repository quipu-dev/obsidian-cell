# 设计稿：cell 作为 Obsidian 插件（多 cell 形态）

本文件记录 vault-cell 的形态设计、已做的决定与验证结果。系统状态以代码与 `AGENTS.md` 为准；这里只写
决策理由与不显然的约束。

## 0. 形态

一个 cell = 一个 Obsidian 插件目录 = 一个可复制闭包：

```
<vault>/
├── .obsidian/plugins/<plugin-id>/      ← 闭包（= 本目录；可复制、可进 git、可当模板）
│   ├── manifest.json / agent.json      ← 身份：manifest.id / agent.id 铸造后不变
│   ├── main.js                         ← 薄适配层（启动层，几乎不改）：
│   │                                     注册视图/命令/设置、解析路径、载入 src/、编排 apply
│   ├── src/*.js                        ← 可变源码（纯 CommonJS，无构建步骤）
│   ├── styles.css                      ← 面板样式（apply 时重新注入）
│   ├── catalog/ / docs/ / AGENTS.md
│   └── data.json                       ← Obsidian 轻设置（不加密钥、不放会话）
├── .softlet/                           ← 整个目录被 ignore
│   └── <plugin-id>/
│       ├── sessions/*.jsonl            ← 会话记忆（只增不改）
│       ├── jobs/*.log                  ← 后台任务完整日志
│       ├── cell-state.json             ← 当前会话 id
│       └── host-state.json             ← 上次 apply 的源码摘要
└── 笔记/…                              ← 用户数据：cell 的输入输出，不是任何 cell 的闭包
```

不可改的基底：Obsidian 桌面版（Electron，渲染进程内嵌完整 Node 20）、`<home>/.config/softlet/` 的
模型目录/机器默认/密钥。

## 1. 已决定的问题

| 问题 | 决定 | 理由 |
|---|---|---|
| 多文件源码还是 bundle？ | **纯 CommonJS 多文件，无构建** | `createRequire` 直接从插件目录加载 `src/` 可行（探针 P1）；源码即运行代码，apply 不需要工具链，也没有产物体积 × N 的问题；模块间用相对 `require('./x.js')`，`obsidian` 模块由适配层作为对象传入（Node 的 require 不认识 `obsidian`） |
| 构建/自检子进程？ | **进程内**：`vm.Script` 语法校验 + 清 require 缓存后 require 自检 | `ELECTRON_RUN_AS_NODE=1 process.execPath` 在这台机器的 Obsidian 上会重新拉起应用并 SIGSEGV（探针 P2 失败），且闭包不该依赖系统 node；`shell` 工具仍可任意起子进程 |
| apply 是重载插件还是换代？ | **进程内模块换代**：清缓存 → require 新模块图 → 建新 Cell → init 通过才换 | 保留旧实例做运行期回滚（require 失败时恢复缓存，旧 Cell 继续服务）；不打断 Obsidian 视图与在途无关状态；也不用 `disablePlugin/enablePlugin`（免 UI 抖动） |
| 自改生效与在途回合 | **交接 + 至多一次续跑** | turn 循环：tool result → `turn/end interrupted reload` → 适配层 swap → 新 Cell `init` 看到它，追加 notice + `turn/resume`，重新进入模型请求。旧实例的循环返回即止 |
| 记忆放哪 | `<vault>/.softlet/<plugin-id>/` | vault 内、被 git/同步 ignore、Obsidian 不索引点目录；闭包与实例状态分开；一个 ignore 点覆盖 N 个 cell |
| vault 访问 | 相对路径 = 闭包根；绝对路径任意；vault 路径写进 `cell_identity` 上下文块 | 保留原 cell 的“OS 权限是唯一边界 + 软约定”；笔记是用户数据不是闭包 |
| 身份保护 | `manifest.json` / `agent.json` 的 `id` 字段写入会被工具拒绝 | 改 id 等于换个体/换安装；身份只在铸造/安装时确定 |
| 面板 UI | 纯 DOM + Obsidian `MarkdownRenderer`，不引 React/打包 | 零构建；markdown 原生渲染；`styles.css` 由 `ui.js` 注入 `<style>`，改样式 apply 即生效 |
| 模型请求 | Node `http`/`https` 手写 SSE，不用渲染进程 `fetch` | 渲染进程 fetch 会被 CORS preflight 挡掉（`app://obsidian.md`）；Node 请求无此限制 |
| 模型配置 | 完全沿用 `<home>/.config/softlet` 三层解析；cell 的 `config.json` 可选完整 pin | 与主 cell 同一契约；密钥永不进 vault；machine default 选不到时 fail closed |
| 提示词 | 系统提示词冻结成 `session/prompt`；身份/约定/工具目录走 `message/context` 上下文块 + `context/digest` 判更新 | 与主 cell 同形：上下文变更追加记录而非重写前缀 |
| 多 cell | 一个 cell 一个插件目录；不共享内核、不做管理器/加载器；注册项一律带 pluginId 前缀 | A1/A4；跨 cell 只经 vault 数据耦合；复制目录即复制个体（同 vault 复制需铸新 id 与新记忆目录） |
| 分发 | 侧载：符号链接或复制目录到 `.obsidian/plugins/<id>/`；不进社区商店 | 商店升级会覆盖被自改过的源码，审核也不接受运行期改写并加载自身代码的形态 |
| 后台任务 | `JobService` 归适配层持有（跨 apply 存活）；被 wait 过的任务结算不重复通知模型 | 热替换不结束任务；未等待的任务结束时写 `<softlet:event kind="job">` |

## 2. 关键机制

### 2.1 启动（main.js）

- `onload` 只注册视图/命令/设置，不连模型；`bootInitial` 清掉上一代插件留在 `require.cache` 里的本目录模块后
  载入 `src/boot.js`，建 `Cell`，把当前源码摘要写进 `host-state.json`。
- 符号链接安装时 Node 的 require 缓存 key 是 realpath：`cachePrefixes` 同时记链接路径与 realpath，清缓存两种前缀都认。
- 视图 `onOpen` → `mountCellInto`：从当前模块图 `require('src/ui.js')` 挂载面板；`onunload` 释放 cell、移除视图叶。

### 2.2 apply

1. `hashSource()`：`src/**/*.js` + `styles.css` 的 sha256；与上次摘要相同 → `unchanged`，不换代码。
2. `prepareApply()`：`vm.Script` 逐个解析 `src/**/*.js`；校验 `manifest.json`/`agent.json` 是合法 JSON。
   失败返回错误文本（作为 `apply` 工具结果回到模型上下文），运行中的代码不动。
3. 回合循环看到 `apply` 的 handoff 标记：写 `turn/end interrupted reload` → `host.swap()`：
   快照并清空本目录 require 缓存 → require 新 `boot.js` → 建新 Cell → `await cell.ready`；
   失败：清掉半载入的新模块、恢复缓存快照、扔回错误，旧循环继续（追加 notice + `turn/resume`）。
   成功：更新 `appliedHash`、dispose 旧 Cell、用新 `ui.js` 重挂面板。
4. 新 Cell `init` 看到最后一个边界是 `turn/end interrupted reload` → 追加 notice + `turn/resume`，
   重新进入模型请求；此时工具表与上下文块（`message/context:update`）都是新的。

### 2.3 会话与恢复

记录类型与字段在 `src/session.js` 顶部注释。启动时 `lastTurnBoundary()`：

- 最后边界是 `turn/start`/`turn/resume`（崩溃或插件卸载留下）→ 给未配对 tool call 补
  「结果未知」工具结果 → `turn/interrupt crash` → notice + `turn/resume` → 续跑；
- 最后边界是 `turn/end interrupted reload|crash` → notice + `turn/resume` 续跑；
- 其它（done / user 停止 / error）不自动续跑。

停止：`stop()` abort 当前请求，写 `turn/end interrupted user` + notice，手动继续由用户再发一句。

### 2.4 工具面

`read` / `write` / `edit` / `ls` / `shell` / `job` / `apply`（`ls` 是第一次自改长出来的能力）。
尺寸上限与前台预算在 `src/tools.js` 顶部常量；`shell` 超过 60 秒自动成为后台任务并返回 job id。

## 3. 验证（在真实 Obsidian 1.8.10 里跑的）

探针与端到端结果（`group/obsidian_plugin/harness/cdp.mjs` 驱动独立 profile 的 Obsidian 实例）：

- P1 多文件源码：符号链接的插件目录可加载；`createRequire` 加载 `src/`，清 `require.cache` 后重新 require 得到新代码。
- P2 `ELECTRON_RUN_AS_NODE`：失败（重入应用并 SIGSEGV）；改用进程内 `vm.Script` + require 自检。
- P3 自重启：改用进程内换代（不依赖 `disablePlugin/enablePlugin`）；交接续跑可靠（见下）。
- P4 面板：现有设计用纯 DOM + `MarkdownRenderer`，挂载无样式冲突。
- 端到端 1（对话 + 工具）：用户消息 → `read` 工具调用 → 回答，usage 正常。
- 端到端 2（自改）：让 agent 给 cell 加 `ls` 工具并更新 catalog → 多次 `edit` → `apply` →
  日志出现 `turn/end interrupted reload` → 新 Cell 出现 `message/context:update`、notice、`turn/resume` →
  新工具表含 `ls`，模型立刻用 `ls` 自测 → `turn/end done`。
- 端到端 3（失败回滚）：语法错误的文件被 `prepareApply` 拒绝；`boot.js` 运行期抛错时 `swap` 回滚，
  旧 Cell 与工具继续可用；源码未变时 `apply` 返回 `unchanged`。
- 端到端 4（崩溃续跑）：构造未闭合回合（带未配对 tool call）后重载插件 → 补「结果未知」工具结果 →
  `turn/interrupt crash` → `turn/resume` → 模型继续并完成。
- 端到端 5（多 cell）：同一 vault 里第二个 cell（`vault-cell-2`，`softlet-ecdb43eb`）可同时启用，
  命令带各自 plugin id 前缀，数据目录与会话独立，禁用一个不影响另一个。

## 4. stage 与 shell 二分

宿主差异：Obsidian 给插件的是 `ItemView.contentEl`（面板），没有文档页面；主题由宿主提供；面板窄。
因此“浮层盖在页面上”改写成 **两个视图 + 两个源码区**：

| 概念 | 视图 type | 源码 | 默认位置 | 归谁 |
|---|---|---|---|---|
| 页面（stage） | `<plugin-id>-stage` | `src/stage/App.js` + `stage.css` | 主工作区新 tab | 这个细胞自己的正文，默认空，agent 长功能的主要改动面 |
| 面板（shell） | `<plugin-id>-shell` | `src/shell/{index,transcript,sessions,settings}.js` + `shell.css` | 右侧栏（没有则主区） | harness 外壳：对话/会话/设置、状态、banner |

- 词表：用户说「页面」指 stage；说「面板 / 浮层 / tab」指 shell。stage 不放 harness 自述。
- 依赖单向且互不依赖：`stage` ↛ `shell`，`shell` ↛ `stage`，两者都 ↛ `src/host/` 内部模块；
  界面只能依赖 Node 内置模块与注入的 `ctx`（`cell`/`viewModel`/`subscribe`/`sendUser`/`stop`/`session` 管理/`openView`/`loadCss`/`notice`）。
- 主题：`src/tokens.css` 是唯一调色板定义处，把 Obsidian 的 `--background-*` / `--text-*` 映射成 `--cell-*`；
  `shell.css` / `stage.css` 只 `var(--cell-*)`，不得出现 `:root` 或自定义变量。
- 边界是机器可检查的契约：`src/host/boundary.js` 在 `apply` 的 `prepareApply` 阶段运行（违规即拒绝，
  错误回到模型上下文）；同一份实现可离线跑 `node tools/check-boundary.js`。
- 视图生命周期：两个视图共享同一个 `Cell`（适配层单例）；`views: Map<view, {kind, unmount}>`；
  `apply` 换代成功后用新模块图重挂所有打开的视图；`ctx` 用 getter 读 `plugin.cell`，不会拿到已 dispose 的旧 Cell。
- 设置页在 Obsidian 插件设置里复用 `shell/settings.js` 的 `renderSettingsTab`（同一份信息与操作）。

验证（真实 Obsidian）：

- 两个视图各自打开：shell 三个 tab（对话/会话/设置）可切换；stage 默认 `.cell-stage-body` 空。
- 边界拒绝：`stage` 里 `require("../shell/...")` → `apply` 失败「边界违规」；`stage.css` 使用未定义变量 → 同样拒绝；
  合法样式与导入通过并返回 `unchanged` 当且仅当源码未变。
- 自改页面：让 agent 给 `src/stage/App.js` 加“vault-cell 的页面 · src/ 下 .js 文件数”，
  它改 `stage/App.js` 与 `catalog/stage-page.md` → `apply` → 页面重挂后显示计数文本，shell 面板照常，`check-boundary.js` 通过。
- 热替换重挂：改 `stage/App.js` 后 `apply`，`views=2`，两视图都用新模块重挂，`<style>` 仍是 3 份（tokens / shell / stage）。

## 5. 对标主仓补齐的特性

第一档（形态完整性与运维）：

- **新建 / 检查 / 脱离工具**（`tools/`）：
  - `cell-new.js`：从模板 cell 复制闭包（跳过 `.git`、记忆、`config.json`）→ 铸新 cell UUID 与 `pluginId = softlet-<id 前 8 位>` →
    改 `manifest.json` / `agent.json` / `main.js` 的 `PLUGIN_ID` → 替换文档与 stage 展示名里的旧身份 →
    `git init` 基线提交 → 契约检查 →（`--vault`）安装进 `.obsidian/plugins/`（默认相对符号链接，`--copy` 复制目录）
    并确保 vault 的 `.gitignore` 有 `.softlet/`。
  - `cell-check.js`：必需文件、身份一致（`manifest.id == softlet-<agent.id 前 8 位>`、`main.js` 的 `PLUGIN_ID`）、
    所有 JS 语法（`vm.Script`）、stage/shell 边界、catalog description；`--live` 经 CDP 验证插件已加载、
    `loadError` 为空、cell 就绪、打开视图数。
  - `cell-detach.js`：把 cell 复制成新 vault 的插件目录（保留同一身份、不带记忆），校验契约并确认文本里
    不再出现源路径，证明脱离源位置能活。
  - `smoke.js`：无 Obsidian 的离线冒烟（本地 stub `/chat/completions` 服务器 + 临时 cell 副本 + 环境变量
    指向临时 `SOFTLET_CONFIG_HOME`）：真实回合调用 `ls` 工具、回合中插话送达、崩溃未闭合回合续跑、
    停止后手动继续——五项断言。
- **插话（steer）**：`Cell.steer(text)` 在回合运行中追加 `message/user {steer:true}`，下一轮请求前清空队列并把
  它的 `seq` 写进 `turn/request.seqs`；投影时包成 `<softlet:interjection>`；`viewModel.pendingSteerSeqs`
  标出还没被任何请求读到的插话，界面标「插话 · 等待模型读到」。
- **停止与继续**：停止仍是 `turn/end interrupted user`；新增 `Cell.continueTurn()`（仅 `user`/`error` 两种中断）
  写 `turn/resume mode:"manual"` 续跑同一回合，界面在无回合且可继续时显示「继续」按钮。
- **会话管理**：`session/title` 记录支持改名；`deleteSession(id)` 删除单个（删当前会话时切到别的或新建）；
  会话 tab 行内「改名」（输入框 + Enter/Esc）与「删除」（`ctx.confirm`）。
- **模型设置可写**：`config.js` 增加 `catalogForUi` / `writeCellModelPin` / `clearCellModelPin` /
  `writeMachineSettings`；设置 tab 的模型表单可在「本 cell 固定」（写 `config.json` 完整 pin）与
  「跟随机器默认」之间切换，也可把选择写为机器默认；保存后 `Cell.refreshConfig()` 重读并通知界面。
  另显示最近用量（`message/assistant.usage`）与上下文窗口。
- **启动层变化提示**：`main.js` 摘要另存 `bootHash`；`prepareApply` 发现它变了就带 `bootChanged: true`，
  `apply` 工具与命令都提示「热替换只换 src/，启动层需重新启用插件」。
- **代级快照与回滚**：每次成功加载/热替换把生效的 `src/` 快照到 `dataDir/generations/<n>/`（保留最近 3 代）；
  命令「回滚到上一代源码」与设置按钮调用 `rollback()`（用户动作，不是模型工具）：用更早一代覆盖 `src/` 并走正常
  热替换。`generationInfo()` 报告当前代与保留代，设置页显示并据此禁用按钮。

仍然不搬的：HTTP 端口与 `/api/*`、SSE、`/api/restart`、`/health`/契约接口、`dist/` 构建、
`start.js` 启动器、主题状态机、页面刷新提示、多实例端口管理——宿主（Obsidian）或现有适配层已承担。

验证（真实 Obsidian + 离线）：

- `node tools/cell-check.js` 通过；`node tools/cell-check.js --live` 连测试实例通过（插件已加载、cell 就绪、视图 2）。
- `node tools/smoke.js` 五项通过。
- 插话（真模型）：回合中 `steer("插话…")` → 运行中 `pendingSteerSeqs` 出现过 → 该 `seq` 出现在某条
  `turn/request.seqs` → 模型最终回复包含「收到插话」；记录流里出现「插话」标签。
- 会话：DOM 里「改名」输入框改标题生效（`session/title`），「删除」删除指定会话。
- 模型设置：设置 tab 切到「本 cell 固定」保存 → `profileSource` 变 `cell`；切回「跟随机器默认」保存 →
  变 `machine`，`config.json` 只剩 `{}`。
- 回滚：给 `stage/App.js` 加注释 → `apply`（代号 3）→ `rollback()` 回到代号 2 的源码（注释消失）并产出代号 4，
  随后 `apply` 返回 `unchanged`。
- `bootChanged`：临时改 `main.js` → `prepareApply().bootChanged === true`，改回后 `false`（且 `unchanged`）。
- `cell-new` + `cell-detach`：在临时目录铸出 `demo-cell`（新 UUID 与 plugin id，装进临时 vault 的符号链接），
  契约检查通过；`cell-detach` 复制到另一临时 vault，契约通过且无源路径引用。
- 两个 cell 都移植了同一份改动（第二个 cell 用相同的 plugin id/名称替换），都通过 `cell-check`、`smoke`、
  `check-boundary` 并在 Obsidian 中加载运行。
