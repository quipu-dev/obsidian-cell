# 记忆放在 <vault>/.softlet/<plugin-id>/，与闭包分开

- 状态：已接受
- 日期：2026-12-18

## 背景

会话、附件、后台任务日志、代级快照与活性文件每份实例各有一份；它们不能混进可复制的闭包，否则复制 cell 会带走别人的记忆，也会被 git 与同步工具带入。

## 决定

- 记忆与运行痕迹放在 `<vault>/.softlet/<plugin-id>/`：`sessions/`、`attachments/`、`jobs/`、`generations/`、`run.json`、`host-state.json`。
- 插件目录（闭包）只放源码、文档、能力地图、工具与本地配置；vault 的 `.gitignore` 加 `.softlet/`。
- 闭包复制（`cell-new`）跳过整个记忆目录。

## 代价

- vault 内多一个隐藏目录；同步/备份工具要显示排除。
- 换 vault 不会带走记忆；记忆备份是使用者的事。
- 一个 vault 里多个 cell 各有记忆目录。

## 备选

- 放插件目录：随复制走且会污染闭包。
- 放 Obsidian 的插件数据目录：不可见、难备份。
