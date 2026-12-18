# 语法与边界校验在进程内完成，不依赖系统 node 子进程

- 状态：已接受
- 日期：2026-12-18

## 背景

渲染进程里没有系统 `node`；`ELECTRON_RUN_AS_NODE=1 process.execPath` 会在 Obsidian 上重入应用并崩溃。`apply` 仍要在换代码前挡住语法错误与 stage/shell 边界违规。

## 决定

- 校验全在进程内：`vm.Script` 逐个解析 `src/**/*.js`；`manifest.json` / `agent.json` 试 parse；`src/host/boundary.js` 检查 stage/shell 边界。
- 运行期自检发生在换代时（新 `boot.js` 的 require 与 `Cell.init`）；失败恢复缓存快照。
- `shell` / `job` 工具仍可起任意子进程——那是 agent 的能力，不是 `apply` 的实现依赖。

## 代价

- `vm.Script` 在渲染进程可能触发 Node 的 deprecation 警告；未来 Electron 若移除 `vm`，要换实现。
- 只做语法与边界，不做类型/语义检查。

## 备选

- 外部 `node` 子进程：路径不可靠，且会重入应用。
- 完全不校验：语法错误会先烧掉正在运行的代码。
