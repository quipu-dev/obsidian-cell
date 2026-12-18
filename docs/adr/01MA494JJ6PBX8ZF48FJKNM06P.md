# 一个 cell 一个插件目录；同一 vault 可多实例，互不 require

- 状态：已接受
- 日期：2026-12-18

## 背景

用户可能在同一 vault 里装多个 cell（做实验、做不同用途）。能力可以复制，但运行期不该互相绑定。

## 决定

- 一个 cell = 一个插件目录 = 一个闭包 + 一份记忆；`manifest.id` 不同、记忆目录不同。
- 视图 type、命令、设置项都带 `PLUGIN_ID` 前缀（`<plugin-id>-stage`、`<plugin-id>-shell` 等），同一 Obsidian 进程里互不冲突。
- 互不 require、不共享状态文件；能力迁移用复制并重写（`docs/horizontal-migration.md`）。
- 复制同一 cell 到同 vault 时必须铸新 id（`tools/cell-new.js`）。

## 代价

- 多份重复代码（每个 cell 一份闭包）。
- 共享一个 Obsidian 进程；没有全局协调者。

## 备选

- 一个管理器加多个插件：引入常驻管理者与注册表。
- 共享内核库：跨闭包依赖，复制后要带一份且版本要对齐。
