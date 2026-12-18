description: harness 外壳（shell）：对话/会话/任务/设置四个 tab 的面板视图，按回合渲染的转录、可折叠过程块、流式回复、回合中插话、用量底栏、后台任务名册、会话搜索与菜单、模型设置与源码回滚。

# 面板（shell）

- 源码：`src/shell/index.js`（面板骨架、tab 与组合）、`turns.js`（记录→回合投影，纯函数）、`transcript.js`（增量对账的 DOM 渲染）、`tool-view.js`（工具行语义分段）、`usage.js`（用量投影）、`jobs.js` + `jobs-pane.js`（任务 tab）、`sessions.js`、`settings.js`、`shell.css`。
- 视图：`<plugin-id>-shell`，在右侧栏（没有则退主区）。tab 与草稿状态存 `sessionStorage`，热替换重挂不丢。
- 对话：按回合渲染——用户气泡开一个回合，思考/工具/上下文块/通知是过程行并聚成可折叠过程块（系统提示词投影成装载回合的第一块，头部写「上下文装载 · N 块」），头部有状态字形、时长、步数、工具名；正在运行的回合底部有整秒计时；折叠状态按会话/回合/块位置存 `sessionStorage`；新内容只在读者停在底部时跟随，否则出现「新内容 ↓」浮钮。
- 渲染是增量的：每条可见项有稳定 key 与内容签名，签名未变复用原 DOM 节点（折叠、滚动与已渲染 markdown 不被重建）。
- 输入框按内容自适应高度；Enter 发送、Shift+Enter 换行，IME 组合输入期间的 Enter 不发送；草稿按会话分开关。支持粘贴或拖入图片（见 `catalog/attachments.md`），缩略图条显示待发送图片。回合运行中变成「插话」，消息在模型下一次请求前以 `<softlet:interjection>` 送达；停止后按钮变成「继续」（`turn/resume manual`）。
- 底栏：上下文占用、缓存命中率、会话累计 token；点击展开明细（未缓存输入 / 缓存读取 / 缓存写入 / 输出含思考 / 调用次数）。
- 会话 tab：按标题或 id 搜索、最近修改时间倒序、行内「⋯」菜单（复制会话 ID、改会话名、二次确认删除；当前会话不能删）、新建、清空记忆。
- 任务 tab：宿主级后台任务名册（进行中 / 已结束分组），行内显示标签、耗时与状态字形，可展开看命令与日志尾巴（运行中每 900ms 轮询，读者在底部才跟随），两段式确认停止，可清空已结束任务；有运行中任务时 tab 上显示数量徽标。任务数据来自 `ctx.jobs`（`main.js` 注入，改它需重新启用插件）。
- 设置 tab：模型设置表单（本 cell pin 写 `config.json` / 跟随机器默认 / 写为机器默认；未保存草稿存 `sessionStorage`，热替换后保留并标「未保存」）、最近用量与上下文窗口、源码代与回滚按钮、路径与工具。Obsidian 插件设置页复用 `renderSettingsTab`。
- 只依赖注入的 `ctx`（`viewModel`、`jobs`、`subscribe`、`modelCatalog` 等）；不 import stage 或 host 内部模块；样式只用 `tokens.css` 的 `--cell-*`。
- 离线验证：`node tools/shell-test.js`（纯函数 + 转录渲染，极简 DOM stub）；`node tools/smoke.js`（宿主回合）；`node tools/check-boundary.js`。
