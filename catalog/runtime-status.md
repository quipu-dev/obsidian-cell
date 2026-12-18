description: 活性契约：插件往 `<vault>/.softlet/<plugin-id>/run.json` 写心跳与当前代号，观测站据此判断实例在不在跑

# 运行状态（run.json）

- 写方：`main.js` 的 `writeRunState()`。`onload` 后、每次成功 `apply`/`swap` 换代（经 `snapshotApplied`）、以及每 5 秒一次心跳；`onunload` 时删除文件。
- 字段：`pluginId / cellDir / cellRealDir / vaultDir / dataDir / pid / startedAt / lastSeenAt / generation / appliedHash / bootHash / running / loadError`。
- 它只报告事实，不被这个 cell 读回作为行为依据；`host-state.json` 仍是 apply / rollback 的持久状态。
- 观测站把 `lastSeenAt` 超过约 30 秒的 `run.json` 当作失联（进程崩溃留下的旧文件），不当作在跑；文件不存在表示插件未加载。
- 写是原子的（临时文件 + rename），读方随时只会看到上一份或新的一份，不会读到半截 JSON。
