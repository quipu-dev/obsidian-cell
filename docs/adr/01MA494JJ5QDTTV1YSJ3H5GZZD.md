# 会话与 node 宿主共用同一个格式 id：header + {type, seq, time, data}，只增不改

- 状态：已接受
- 日期：2026-12-18

## 背景

外部观测站（cellwright 的会话文件四视图、指标、转录）直接读会话文件；如果 obsidian cell 用另一种格式，就要第二个解析器。记录类型与字段词表在两个实现之间重复是已知成本。

## 决定

- 首行 header `{type:"session", format, id, instanceId, createdAt}`，其后每条 `{type, seq, time, data}`；`format` 是 `@softlet/session` 的 `SESSION_FORMAT` 字面量 `01M9G0FKZQBHMSQ8QB0W9TFJ1C`，只比较相等。
- 文件在 `<vault>/.softlet/<plugin-id>/sessions/<id>/session.jsonl`，`sessions/current` 一行指针。
- 只增不改；同名块/标题以最后一条为准；词表破坏性变更铸新 format id，旧会话不迁移。
- 记录词表与字段形状见 `catalog/sessions.md`。

## 代价

- 两份实现（`@softlet/session` 的 TS 与 `src/host/session.js` 的 CommonJS）要人工同步；词表变动要两边同提交。
- 共享词表意味着任一实现加字段，另一边的读取方要容忍（未知字段忽略）。

## 备选

- 自己的格式：观测站要第二个解析器，跨 cell 复用归零。
- 一个共享库：跨 cell 的运行时依赖，复制后要带一份。
