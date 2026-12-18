# stage 与 shell 二分且单向隔离，样式只消费 tokens.css

- 状态：已接受
- 日期：2026-12-18

## 背景

Obsidian 给插件的是侧栏面板与工作区视图。用户说「页面」时指的是这个细胞自己的正文，不是对话面板的 tab；两者混在一起会让 agent 长出界面时改到 harness 外壳，或让外壳依赖被改的页面。

## 决定

- 两个源码区、两个视图：`src/stage/`（`<plugin-id>-stage`，页面正文，默认空）与 `src/shell/`（`<plugin-id>-shell`，对话面板外壳），互不 `require`，也不 `require` `src/host/` 内部模块。
- 界面只依赖注入的 `ctx` 与 Node 内置模块；样式只消费 `src/tokens.css` 的 `--cell-*`（映射 Obsidian 主题变量），不得出现 `:root` 或自定义变量。
- 规则由 `src/host/boundary.js` 机器检查：`apply` 时跑，也可离线 `node tools/check-boundary.js`。

## 代价

- 界面代码不能复用 host 的模块，需要经 `ctx` 注入（多一层接口）。
- 样式变量集中一处，新增视觉需要先改 `tokens.css`。

## 备选

- 单区界面（页面与面板同源）：改页面会动到外壳；用户说的「页面」无法定点替换。
