description: 系统提示词与上下文块：冻结的元规则、身份/约定/工具目录三块、更新与事件、转录上的上下文行

入口：`src/host/prompt.js`（系统提示词与块正文/标签）、`src/host/cell.js`（`ensureContext`、`appendEvent`、`buildMessages`）、`src/shell/turns.js`（转录投影）。

- 系统提示词只放元规则，首次运行时冻结成一条 `session/prompt` 记录（`data.text`），之后每轮原样重发。三段：开头角色说明、`<context_blocks>`（怎么读命名块）、`<rules>`（通用工作规矩）；不提细胞名字、根目录、工具或 `AGENTS.md`。
- 三个上下文块：`cell_identity` / `project_instructions` / `tool_catalog`；各是一条 `message/context` 记录（`data.block` / `text` / `mode` / `digest` / `names?`）。`project_instructions` 两个约定文件都不存在时整块省略；`tool_catalog` 的 `names` 是工具名集合。
- 每个块正文以「以下是本会话的最新一份……」开头；`project_instructions` 里机器级与细胞级分别包 `<softlet:machine path="…">` 与 `<softlet:cell path="…">`，各有大小上限。
- 装载：`ensureContext` 只看会话里有没有这个名字（没有就 `mode: "load"`）。每次请求前再比正文摘要，变了就追加 `<softlet:update kind="…">`（`mode: "update"`），正文开头写集合变化摘要（`- 新增：…` / `- 移除：…（不要再调用它）`），记录带 `change`；同一份内容只发一次。改 `AGENTS.md` 或工具文案随下一次请求生效，不需要重载。
- 事件：`message/context { block: "job", mode: "event" }`（后台任务结束；不淘汰同名块，不带 `digest`/`names`）。`silent: true` 的 `message/notice` 只给读者看，不进模型上下文。
- 模型侧：`session/prompt` 作为请求的 system；`message/context` 投影成 `user` 消息、文本原样。
- 转录：最后一条 `session/prompt` 投影成最前面的 `system_prompt` 块（「系统提示词」）；上下文行标题 `X已装载 / X已更新 / X已结束`，update 带 `新增 … · 移除 …` 摘要；装载回合头部写「上下文装载 · N 块」（四块）。

验证：`node tools/smoke.js`（system/prompt 冻结与三块形状、names/change、event、silent）、`node tools/shell-test.js`（投影与转录渲染）。
