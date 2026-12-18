# 面板用纯 DOM + Obsidian MarkdownRenderer，不引入框架与打包

- 状态：已接受
- 日期：2026-12-18

## 背景

面板含对话转录、会话、任务与设置四个 tab。Obsidian 提供 `ItemView`、`MarkdownRenderer` 与主题变量，渲染进程里没有现成的打包管线（也不想要）。

## 决定

- `src/shell/`、`src/stage/` 用纯 DOM 与注入的 `ctx`；不引 React/Preact/打包器。
- markdown 用 `MarkdownRenderer` 渲染（raw HTML 保持文本）。
- 样式只消费 `src/tokens.css` 的 `--cell-*`（映射 Obsidian 主题变量）。
- 增量渲染靠稳定 key + 内容签名对账，折叠状态存 `sessionStorage`。

## 代价

- 手写 DOM 与对账逻辑；没有组件生态。
- 没有类型与模板编译；DOM 结构靠测试（`tools/shell-test.js`）锁。

## 备选

- React/Preact：多一个打包器、产物与依赖树，和「无构建」冲突。
