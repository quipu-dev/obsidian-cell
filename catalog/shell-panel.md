description: harness 外壳（shell）：对话/会话/设置三个 tab 的面板视图，流式回复、折叠思考与工具调用、会话管理、状态与设置。

# 面板（shell）

- 源码：`src/shell/index.js`（面板骨架与三个 tab）、`transcript.js`、`sessions.js`、`settings.js`、`shell.css`。
- 视图：`<plugin-id>-shell`，在右侧栏（没有则退主区）。
- 设置页在 Obsidian 的插件设置里复用 `shell/settings.js` 的 `renderSettingsTab`。
- 只消费注入的 `ctx`；不 import stage 或 host 内部模块；样式只用 `tokens.css` 的 `--cell-*`。
