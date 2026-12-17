description: harness 外壳（shell）：对话/会话/设置三个 tab 的面板视图，流式回复、折叠思考与工具调用、回合中插话、停止与继续、会话管理、模型设置与用量、源码回滚。

# 面板（shell）

- 源码：`src/shell/index.js`（面板骨架与三个 tab）、`transcript.js`、`sessions.js`、`settings.js`、`shell.css`。
- 视图：`<plugin-id>-shell`，在右侧栏（没有则退主区）。
- 对话：Enter 发送；回合运行中输入框变成「插话」（steer），消息在模型下一次请求前以 `<softlet:interjection>` 送达，未读到前标「插话 · 等待模型读到」；停止后按钮变成「继续」（`turn/resume manual`，不重发 prompt）。
- 会话：新建、切换、改名（`session/title` 记录）、删除单个、清空记忆。
- 设置：模型设置表单（本 cell pin 写 `config.json` / 跟随机器默认 / 写为机器默认）、最近用量与上下文窗口、源码代与回滚按钮、路径与工具。
- 设置页在 Obsidian 的插件设置里复用 `shell/settings.js` 的 `renderSettingsTab`。
- 只消费注入的 `ctx`；不 import stage 或 host 内部模块；样式只用 `tokens.css` 的 `--cell-*`。
