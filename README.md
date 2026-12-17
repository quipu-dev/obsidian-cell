# vault-cell —— Obsidian cell 插件

一个文件夹就是一个细胞：它作为 Obsidian 插件运行，面板里对话，agent 通过工具改**自己的源码**，
`apply` 校验并把新代码热替换进正在运行的插件。

## 安装（侧载）

Obsidian 要求插件位于 `<vault>/.obsidian/plugins/<manifest.id>/`：

```sh
ln -s <本目录的绝对路径> <vault>/.obsidian/plugins/softlet-cf30cb91
```

（或把本目录复制到那里。）然后在 设置 → 第三方插件 里启用「Softlet Cell」。

vault 的 `.gitignore` 加一行 `.softlet/`，同步工具也排除它：那是记忆与运行痕迹，不是闭包。

## 目录

- `manifest.json` / `agent.json`：Obsidian 插件清单与 cell 身份；id 铸造后不变。
- `main.js`：Obsidian 适配层（启动层）：注册面板/命令/设置、解析路径、载入 `src/`、编排 `apply`。
- `src/*.js`：可变源码（纯 CommonJS，无构建）：`cell.js` 宿主与会话循环、`model.js` 流式请求（Node http/https 手写 SSE，避开渲染进程 fetch 的 CORS）、
  `config.js` 模型配置解析、`prompt.js` 提示词与上下文块、`tools.js` 工具面（read / write / edit / ls / shell / job / apply）、`jobs.js` 后台任务、`ui.js` 面板。
- `styles.css`：面板样式（apply 时重新注入）。
- `catalog/`：能力地图；`AGENTS.md`：本细胞约定；`docs/design.md`：设计稿。

## 路径约定

| 角色 | 位置 |
|---|---|
| 闭包（可复制、可进 git） | 本目录（插件目录） |
| 记忆（会话/附件/日志/jobs，被 ignore） | `<vault>/.softlet/<manifest.id>/` |
| 用户数据（笔记） | `<vault>` 其余部分，不是任何 cell 的闭包 |
| 模型与密钥（机器级） | `<home>/.config/softlet/` |

## 自改回路

1. 面板里说话 → agent 用 `read`/`write`/`edit` 改 `src/*.js`（及 `catalog/`）。
2. agent 调 `apply`：适配层算源码摘要（未变 → unchanged）、`vm.Script` 语法校验、清 require 缓存、
   用新模块建新 `Cell` 并等 `init` 完成；任一步失败回滚缓存，旧代码继续服务。
3. 成功时旧 Cell 停下、日志里写 `turn/end interrupted reload`，新 Cell `init` 看到它并自动续跑同一回合——
   新加的工具/界面立即出现在下一步请求里。

## 多 cell

同一 vault 可放多个 cell 目录（各自不同 manifest id）。它们共享一个 Obsidian 进程，但代码、记忆、命令与面板互不共享；
能力迁移用复制并重写，不互相 require。
