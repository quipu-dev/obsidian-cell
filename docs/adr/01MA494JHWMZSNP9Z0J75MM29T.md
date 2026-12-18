# apply 是进程内模块换代，不重载插件

- 状态：已接受
- 日期：2026-12-18
- 相关：ADR-58CDW4X1（交接续跑）

## 背景

`apply` 后要让新源码生效。`disablePlugin/enablePlugin` 会抖动 UI、重挂视图并可能打断在途回合；整进程重启更重。

## 决定

- `swap()` 清本目录的 require 缓存（路径与 realpath 两种前缀）→ require 新 `src/boot.js` → 建新 `Cell` 并等 `init` 完成 → 换上新 Cell、用新模块重挂所有打开的 stage/shell 视图。
- 任一步失败：恢复缓存快照，旧 Cell 继续服务，错误回到模型上下文。
- 启动层 `main.js` 不换代；摘要单独记录，变了返回 `bootChanged: true`。

## 代价

- 旧模块图留在 Node 模块表里直到 Obsidian 重载/重启进程（每次 apply 略增内存）。
- 视图必须重挂，旧节点被替换。

## 备选

- 重新启用插件：UI 抖动，且重跑 `onload`。
- 重启 Obsidian：打断一切。
