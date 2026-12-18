# 这个文件夹是一个 Obsidian cell 插件

它是 Obsidian 的插件闭包，也是一个 softlet cell：源码、约定、能力地图都在这里；记忆在
`<vault>/.softlet/<plugin-id>/`（被 git 与同步 ignore）。

## 项目约定

- 用户说「页面」时指 `src/stage/App.js` 的正文（stage 视图），不是 shell 面板里的 tab；只有说「面板 / 浮层 / tab」时才指 `src/shell/`。
- `stage` 要能整块替换：里面不放 harness 的自述（名字、版本、使用说明、欢迎屏），那些属于 shell 与设置页；空着的正文才是可改的正文。
- stage 与 shell 是二分且**单向隔离**的（`src/host/boundary.js` 在 `apply` 时机器检查，也可跑 `node tools/check-boundary.js`）：
  - `src/stage/` 与 `src/shell/` 互不 `require`，也不 `require` `src/host/` 内部模块；界面只能依赖注入的 `ctx` 与 Node 内置模块；
  - `src/shell/*.css`、`src/stage/*.css` 只消费 `src/tokens.css` 里定义的 `--cell-*`，不得出现 `:root` 或自定义变量（调色板只在 `tokens.css`，映射 Obsidian 的主题变量）。
- 入口是 `main.js`（Obsidian 适配层 / 启动层，几乎不改；改它要重新启用插件）。它注册两个视图：`<plugin-id>-stage`（主工作区页面）与 `<plugin-id>-shell`（侧栏面板）。
- 可变源码都在 `src/`（纯 CommonJS，**没有构建步骤**），改完调 `apply` 即热替换并重挂所有打开的视图；
  `apply` 失败（语法 / 边界 / 身份文件 / 运行期自检）时旧代码继续服务，错误回到下一轮上下文。
- `src/host/` 是宿主与协议（会话、模型、工具、任务）；`src/boot.js` 是入口；`src/host/boundary.js` 是边界检查。
- 相对路径从插件根算起，绝对路径原样使用；vault 里的笔记是用户数据，不是闭包，改之前先确认用户要的就是改笔记。
- 不要改 `manifest.json` / `agent.json` 的 `id`（工具层会拒绝）：身份只在外部铸造或安装时确定。
- 密钥只在环境变量或 `<home>/.config/softlet/credentials.env`；模型默认值在 `<home>/.config/softlet`；
  `config.json`（gitignored）可放完整 model pin。
- 文档：`docs/whitepaper.md` 规定性质；`docs/cell.md` 是运行契约；`docs/adr/` 是决策记录（约束、选了什么、代价）；`docs/design.md` 是形态决策与机制；`docs/horizontal-migration.md` 是跨树搬能力的流程。改代码前先读相关那条（ADR 用 `ADR-<末八位>` 引用，`node tools/adr-check.js` 校验）。
- 文档只写当前状态（不写变化叙述与能从代码/工具读出的计数）；能力变动与 `catalog/` 同一次提交（见上一条）。
- 新增能力放 `src/`，能力变动同时在 `catalog/` 加或改条目。
- 验证：`node tools/cell-check.js`、`node tools/adr-check.js`、`node tools/check-boundary.js`、`node tools/shell-test.js`、`node tools/smoke.js`（覆盖范围见 `catalog/dev-tools.md`）。
- `jobs.js` 的实例归适配层持有（跨 apply 存活）；改 `jobs.js` 要重新启用插件才生效。
- 同一 vault 里可以同时有多个 cell 插件（各自独立闭包、独立记忆）；不要互相 require，也不要共享状态文件。
- 新建 cell 用 `node tools/cell-new.js <target> [--name name] [--vault vaultDir] [--copy]`；契约检查 `tools/cell-check.js`；脱离验证 `tools/cell-detach.js`；离线冒烟 `tools/smoke.js`；边界检查 `tools/check-boundary.js`。
- 回滚（`rollback`）是用户动作（命令 / 设置按钮），不是模型工具；每次成功 boot/apply 都会把生效的 `src/` 快照进 `dataDir/generations/<n>/`（保留 3 代）。
- 回合中用户的补充是插话（`message/user` 的 `data.steer: true`，投影成 `<softlet:interjection>`）；`turn/request` 的 `data.seqs` 记下这次请求带走了哪些插话。
- 停止的回合可用「继续」手动续跑（`turn/resume manual`）；不要在源码里把自动续跑范围扩到 user/error 之外。
