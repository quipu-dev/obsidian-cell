# 后台任务归适配层持有，跨 apply 存活

- 状态：已接受
- 日期：2026-12-18

## 背景

`apply` 会销毁并重建 `Cell`；正在跑的长命令不应该因此被杀掉或丢失日志。任务名册与日志是宿主级资源。

## 决定

- `JobService` 实例由 `main.js`（插件）持有，传给每个 `Cell`；跨 apply 存活，`dispose` 不杀任务。
- 任务用 `/bin/bash -lc`，进程组隔离；日志落 `<dataDir>/jobs/<id>.log`。
- 被 `job wait` 等过的任务结算时不重复通知模型；未等待的任务结束时写 `message/context {block:"job", mode:"event"}`（见 ADR-PT34BZ9M）。
- 改 `jobs.js` 要重新启用插件（它的模块由适配层 require）。

## 代价

- `jobs.js` 不在热替换范围内：改它要重载插件。
- 任务归整个插件（跨会话）；会话切换不切换任务名册。

## 备选

- 任务归 `Cell`：每次 apply 杀任务、清名册。
