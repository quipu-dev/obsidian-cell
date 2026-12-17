description: 页面正文（stage）：这个细胞自己的界面，默认空白，交给 agent 生长；与 shell 外壳单向隔离。

# 页面（stage）

- 源码：`src/stage/App.js` 的 `mountStage(ctx)` 与 `stage.css`。
- 视图：`<plugin-id>-stage`，在主工作区新开 tab。
- 默认空着，不放 harness 自述（名字、模型、工具列表、使用说明都在 shell/设置里）。
- 边界：不 import shell；不 import host；样式只消费 `tokens.css` 的 `--cell-*`（`src/host/boundary.js` 检查）。
- 现状：`.cell-stage-body` 显示「vault-cell 的页面」和 `src/` 下 `.js` 文件数量（用 Node 内置 `fs`/`path` 从 `ctx.cell.env.cellDir` 递归统计）。
