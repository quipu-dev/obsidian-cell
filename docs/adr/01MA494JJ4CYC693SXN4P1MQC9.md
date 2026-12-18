# 系统提示词冻结成 session/prompt，身份、约定、工具目录作为上下文块追加

- 状态：已接受
- 日期：2026-12-18
- 相关：ADR-J3H5GZZD（会话格式）

## 背景

系统提示词是请求的第一个 token；会变的东西（`AGENTS.md`、工具文案、cell 身份）若放进系统提示词，任何编辑都会让整段前缀缓存失效、并迫使每轮重建提示词。

## 决定

- 系统提示词只放元规则（角色说明 + `<context_blocks>` 读取规则 + `<rules>` 通用规矩），不提 cell 名字、路径、工具或 `AGENTS.md`。
- 会话首次运行时冻结成一条 `session/prompt` 记录，之后每轮原样重发。
- 身份 / 项目约定 / 工具目录各是一条 `message/context` 块（`cell_identity` / `project_instructions` / `tool_catalog`），投影成 `user` 消息原样发送。
- 每次请求前比正文摘要，变了追加 `<softlet:update kind="…">`（`mode:"update"`）；同名块以最后一份为准。

## 代价

- 改了系统提示词对旧会话不生效（要新会话）；旧会话的 system 仍是冻结的那份。
- 每个会话多三条块记录；块与提示词两处维护。

## 备选

- 每轮重建 system prompt：前缀缓存全失效。
- 把身份写进 system：每个 cell 的提示词不同，无法共享。

## 复看条件

需要跨会话更新系统提示词（例如安全规则）且旧会话也要生效时。
