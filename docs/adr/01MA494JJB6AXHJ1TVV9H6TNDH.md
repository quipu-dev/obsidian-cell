# 工具面不含 ls：列目录走 shell

- 状态：已接受
- 日期：2026-12-18

## 背景

node 宿主的工具面是 `read` / `write` / `edit` / `shell` / `job` / `apply`，没有单独的 `ls`；`shell` 本来就能列目录。多一个 `ls` 让目录操作多一条要学的路、多一份提示词与参数渲染分支。

## 决定

- 工具面六件：`read` / `write` / `edit` / `shell` / `job` / `apply`。
- `read` 的提示与目录报错都指向 `shell`；`tool-view.js`、`turns.js` 去掉 `ls` 的标题与摘要分支。
- 旧会话里的 `ls` 调用回退到通用渲染（标题用工具名）。

## 代价

- 列目录要说 `shell`（多一层 shell 调用）；没有专门的目录摘要。
- 旧日志中的 `ls` 行显示为原始工具名。

## 备选

- 保留 `ls`：与 node 宿主不一致，多一个工具面。
