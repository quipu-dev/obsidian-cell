description: apply 与热替换：源码摘要/语法/身份/边界校验、清缓存换代、交接续跑、代级快照与回滚、启动层 bootChanged

# apply 与热替换

入口：`main.js`（`prepareApply` / `swap` / `snapshotApplied` / `rollback`、命令「应用源码改动（apply）」「回滚到上一代源码」）、`src/host/tools.js` 的 `apply` 工具、`src/host/cell.js` 的回合交接。

- 校验（`prepareApply`）：`src/**/*.js|css` 的 sha256 摘要，未变 → `unchanged` 不换代码；变化 → `vm.Script` 逐个语法解析 → `manifest.json` / `agent.json` 是合法 JSON → `src/host/boundary.js` 的 stage/shell 边界检查。任一步失败：错误作为工具结果回到模型，代码不动。
- 换代（`swap`）：清本目录的 require 缓存（符号链接同时认 realpath 前缀）→ require 新 `src/boot.js` 建新 `Cell` 并等 `init` 完成 → 换上新 Cell、重挂所有打开的 stage/shell 视图。失败恢复缓存快照与旧 Cell，旧代码继续服务。
- 交接：`apply` 工具返回 `handoff`，回合循环写 `turn/end {status:"interrupted", reason:"reload"}` 后调 `host.swap()`；新 `Cell` 的 `init` 看到该边界 → 追加 silent notice + `turn/resume`，用新代码续跑同一回合（不重发 prompt）。
- 代级快照与回滚：每次成功加载/热替换把生效的 `src/` 复制到 `<dataDir>/generations/<n>/src/`（保留最近 3 代）；`host-state.json` 记 `appliedHash` / `bootHash` / `generation`。`rollback()` 是用户动作：取较早一代覆盖 `src/` 并走正常热替换（回合运行中拒绝）。
- 启动层：`main.js` 的摘要单独记录；`apply` 发现它变了会返回 `bootChanged: true`——热替换只换 `src/`，启动层要重新启用插件。
- `snapshotApplied` 之后同时写 `run.json`（字段见 `catalog/runtime-status.md`）。

验证：`node tools/cell-check.js`（语法与边界）、`node tools/check-boundary.js`；换代与回滚依赖 Obsidian 的插件生命周期，无独立离线测试（`tools/smoke.js` 的 host stub 只覆盖回合与交接记录）。
