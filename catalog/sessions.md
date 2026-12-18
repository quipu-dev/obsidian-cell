description: 会话记忆：`sessions/<id>/session.jsonl` 与 node 宿主同一个会话格式（header + `{type,seq,time,data}`），`sessions/current` 指向当前会话

# sessions

入口：`src/host/session.js`（`SessionStore` / `titleOf` / `sessionTitle`）；写方是 `src/host/cell.js` 的回合循环；读方是 `cell.js` 的 `buildMessages` / `viewModel` 与 `src/shell/transcript.js`。

- **布局**：`<vault>/.softlet/<plugin-id>/sessions/<id>/session.jsonl`；`sessions/current` 是一行文本的当前会话 id。没有 `cell-state.json`。
- **文件**：首行 header `{type:"session", format:"01M9G0FKZQBHMSQ8QB0W9TFJ1C", id, instanceId, createdAt}`；其后每行一条记录 `{type, seq, time, data}`，只增不改。格式 id 与 node 宿主细胞（`@softlet/session` 的 `SESSION_FORMAT`）同一个字面量：同一个词表，外部观测站（cellwright 的会话文件四视图、指标、转录）直接读这份文件。
- **记录词表**：`session/prompt`（冻住的系统提示词；投影时是最前面的 `system_prompt` 上下文块）、`message/context`（每个上下文块一条：`data.block` / `text` / `mode load|update|event` / `digest?` / `names?` / `change?`；update 正文以集合变化摘要开头，event 是后台任务结束等事实）、`message/user`（`data.steer` 是插话）、`turn/start`（`data.turnId` / `text?`）、`turn/user`、`assistant/partial`（`data.runId/draftId/text/thinking`，每 400ms 一次增量）、`message/assistant`（`data.text/reasoning/toolCalls/model/draftId`）、`tool/call`、`tool/result`（`data.ok/preview/toolCallId`）、`message/tool`、`usage`（`data.input/output/total/cacheRead?/reasoning?/model`）、`turn/request`（`data.seqs`）、`turn/assistant`（回合最终回答）、`turn/end`（`data.status/reason?`）、`turn/interrupt`、`turn/resume`、`session/title`、`message/notice`（`data.text` / `silent?`：silent 只给读者看，不进模型上下文）。
- **标题**：第一个回合写一条 `session/title`（取第一句用户输入）；改名也是追加 `session/title`，后写的赢。
- **只增不改**：崩溃留下的半行跳过不修复；`seq` 连续递增；读取方只用最后一条同名块/标题。
- **换格式的规矩**：词表破坏性变更要铸新的 format id 并且不迁移旧会话；实验区实例删掉后重铸（见 `docs/cell.md`「换格式与重铸」）。

验证：`node tools/smoke.js`（真实回合、会话文件 header 与记录形状、插话、崩溃续跑、停止后继续）、`node tools/cell-check.js`（必需文件与语法）。
