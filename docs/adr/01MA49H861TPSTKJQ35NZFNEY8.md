# 宿主与适配层承担端口、接口与启动器的角色，不搬 node 宿主的 HTTP 体系

- 状态：已接受
- 日期：2026-12-18

## 背景

node 宿主细胞的形态里有一整套进程边界：HTTP 端口、`/api/*` 与契约接口、SSE 更新流、`/api/restart` 与 `/health`、`dist/` 产物构建、`start.js` 启动器与多实例端口管理。Obsidian 插件的宿主是 Obsidian 本身（Electron 渲染进程），这些角色大部分已由宿主与薄适配层承担。

## 决定

- 不搬 node 宿主的 HTTP 端口、`/api/*`、SSE、`/api/restart`、`/health` 与契约接口、`dist/` 构建、`start.js` 启动器与多实例端口管理。
- 对应角色：视图/命令/设置页与 `ItemView` 由 Obsidian 承担；「更新页面」由 `apply` 后用新模块重挂视图完成；活性与代号写 `run.json` 供外部读；`swap` 与回滚在进程内完成（ADR-J75MM29T）；检查走 `tools/` 脚本（`catalog/dev-tools.md`）。

## 代价

- 没有跨进程接口可被外部调用；外部只能读文件（`run.json`、`sessions/`）或用 CDP 调试端口。
- 加载失败后没有 `/api/restart` 兜底，只能重新启用插件（外部修复通道）。

## 备选

- 在插件里再起一个 HTTP 服务：与 Obsidian 的进程模型、端口管理、安全面都无关，只会多一套要维护的契约。
