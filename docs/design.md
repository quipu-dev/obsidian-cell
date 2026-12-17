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
