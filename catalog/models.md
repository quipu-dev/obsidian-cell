description: 模型配置与设置：机器目录 / 机器默认 / cell 完整 pin 的三层解析，密钥来源，fail closed 与设置页写回

# 模型配置

入口：`src/host/config.js`（解析与写回）、`src/host/cell.js`（`refreshConfig`）、`src/shell/settings.js`（设置 tab）、`main.js`（设置页注入）。

- 解析顺序：代码默认（官方）← 机器默认（`settings.json`）← `config.json` 的 `model`。没有 `model` 的 cell 跟随机器默认；有就是 pin，必须是完整 profile（`baseURL` + `model`，非官方还要 `apiKeyEnv`）；半截的 pin 视为错误，不拿默认值补。
- `settings.json` 存在但选不到 provider/model 时 fail closed：返回 `error`，聊天禁用，不回落官方端点。
- 服务目录：`<home>/.config/softlet/models.json` 的 `providers.*` —— `baseURL`、`apiKeyEnv`、可选 `sessionHeader`、`models`（`id` / `name` / `reasoning` / `inputModalities` / `contextWindow` / `maxOutputTokens`）；不含密钥。
- 密钥：按 profile 的 `apiKeyEnv` 取，同名环境变量优先，然后 `credentials.env`（`SOFTLET_CREDENTIALS` 覆盖文件，`SOFTLET_CONFIG_HOME` 覆盖配置目录）；只有官方端点没写 `apiKeyEnv` 时用 `DEEPSEEK_API_KEY`。
- 请求参数：`sessionHeader` 把会话 id 放进该请求头；`inputModalities` 不含 `image` 时 `Cell.visionEnabled()` 为 false（附件收稳定占位文本）；`reasoning` / `reasoningEffort` / `temperature` / `maxOutputTokens` 随 profile 写进请求体。
- 历史思考回传：投影（`Cell.buildMessages`）把 `message/assistant.reasoning` 带进 assistant 消息（记录的 `model` 与当前模型不同则丢弃）；`wireMessages` 把它写成 `reasoning_content` —— V4 系（含未列出的 id）每条 assistant 都带，没有思考时空串；旧系（`deepseek-chat` / `deepseek-reasoner` / v1–v3）只带最后一条 user 之后的思考（ADR-YNP3AJWQ）。
- 设置 tab：候选来自 `catalogForUi`；可写本 cell 完整 pin（`writeCellModelPin`）、删 pin 恢复跟随（`clearCellModelPin`）、写机器默认（`writeMachineSettings`）；保存后 `Cell.refreshConfig()` 重读并通知界面。写回是原子写（临时文件 + rename）。
- 显示：最近一次 `usage` 与声明的 `contextWindow`（未声明就不给占用率）。

验证：`node tools/smoke.js` 经 stub 模型走 `settings.json` 默认与 `credentials.env`；`node tools/cell-check.js` 语法。
