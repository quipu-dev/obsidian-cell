description: 面板对话：在 Obsidian 侧栏里和 cell 对话，流式回复、折叠思考与工具调用、新建/切换/清空会话。

# 面板对话

- 界面：`src/ui.js`（纯 DOM，markdown 用 Obsidian 的 `MarkdownRenderer`）。
- 宿主：`src/cell.js`（会话日志、上下文块、回合循环、停止）。
- 模型：`src/model.js` + `src/config.js`（读 `<home>/.config/softlet` 的 models/settings/credentials）。
- 记忆：`<vault>/.softlet/<plugin-id>/sessions/*.jsonl`，只增不改；日志里有未闭合回合时下次启动按至多一次续跑。
