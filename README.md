# vault-cell —— Obsidian cell 插件

一个文件夹就是一个细胞：它作为 Obsidian 插件运行，面板里对话，agent 通过工具改**自己的源码**，
`apply` 校验（语法 + stage/shell 边界）并把新代码热替换进正在运行的插件。

## 安装（侧载）

Obsidian 要求插件位于 `<vault>/.obsidian/plugins/<manifest.id>/`：

```sh
ln -s <本目录的绝对路径> <vault>/.obsidian/plugins/softlet-cf30cb91
```

（或把本目录复制到那里。）然后在 设置 → 第三方插件 里启用「Softlet Cell」。

vault 的 `.gitignore` 加一行 `.softlet/`，同步工具也排除它：那是记忆与运行痕迹，不是闭包。

## 界面：stage 与 shell 二分

- **页面（stage）**：视图 `<plugin-id>-stage`，在主工作区。源码 `src/stage/App.js`，默认空着；
  这是这个细胞自己的正文，agent 长出来的界面住这里。不放 harness 自述。
- **面板（shell）**：视图 `<plugin-id>-shell`，在右侧栏（命令「Softlet Cell: 打开面板」/ ribbon 图标）。
  源码 `src/shell/`：对话 / 会话 / 设置三个 tab、转录、输入框、状态与 banner。
- 两者互不依赖，只依赖适配层注入的 `ctx`；样式只消费 `src/tokens.css` 的 `--cell-*` 变量（映射 Obsidian 主题）。
  边界由 `src/host/boundary.js` 在 `apply` 时机器检查，也可 `node tools/check-boundary.js` 离线跑。

## 目录

- `manifest.json` / `agent.json`：Obsidian 插件清单与 cell 身份；id 铸造后不变。
- `main.js`：Obsidian 适配层（启动层）：注册两个视图/命令/设置、解析路径、载入 `src/`、编排 `apply`。
- `src/tokens.css`：设计 token（唯一调色板定义处）。
- `src/host/`：宿主与协议：`cell.js` 会话循环、`model.js` 流式请求（Node http/https 手写 SSE，避开渲染进程 fetch 的 CORS）、
  `config.js` 模型配置解析、`prompt.js` 提示词与上下文块、`tools.js` 工具面（read / write / edit / ls / shell / job / apply）、
  `jobs.js` 后台任务、`boundary.js` 边界检查、`session.js` 会话存储。
- `src/shell/`：harness 外壳：`index.js` 面板骨架与 tab、`transcript.js`、`sessions.js`、`settings.js`、`shell.css`。
- `src/stage/`：页面正文：`App.js`（默认空）、`stage.css`。
- `src/boot.js`：可变源码入口（适配层每次加载/换代都从这里 require）。
- `catalog/`：能力地图；`AGENTS.md`：本细胞约定；`tools/check-boundary.js`；`docs/design.md`：设计稿。

## 路径约定

| 角色 | 位置 |
|---|---|
| 闭包（可复制、可进 git） | 本目录（插件目录） |
| 记忆（会话/附件/日志/jobs，被 ignore） | `<vault>/.softlet/<manifest.id>/` |
| 用户数据（笔记） | `<vault>` 其余部分，不是任何 cell 的闭包 |
| 模型与密钥（机器级） | `<home>/.config/softlet/` |

## 自改回路

1. 面板里说话 → agent 用 `read`/`write`/`edit`/`ls` 改 `src/`（及 `catalog/`）。
2. agent 调 `apply`：源码摘要（未变 → unchanged）→ 语法校验 → 身份文件校验 → stage/shell 边界检查 →
   清 require 缓存 → 用新模块建新 `Cell` 并等 `init` 完成；任一步失败回滚缓存，旧代码继续服务。
3. 成功时写 `turn/end interrupted reload`，新 Cell `init` 看到它并自动续跑同一回合；
   所有打开的视图（页面与面板）用新模块重挂。

## 多 cell

同一 vault 可放多个 cell 目录（各自不同 manifest id）。它们共享一个 Obsidian 进程，但代码、记忆、视图与命令互不共享
（视图 type 与命令都带 plugin id 前缀）；能力迁移用复制并重写，不互相 require。
