# 这个文件夹是一个 Obsidian cell 插件

它是 Obsidian 的插件闭包，也是一个 softlet cell：源码、约定、能力地图都在这里；记忆在
`<vault>/.softlet/<plugin-id>/`（被 git 与同步 ignore）。

## 约定

- 入口是 `main.js`（Obsidian 适配层 / 启动层，几乎不改；改它要重新启用插件）。
- 可变源码全部在 `src/*.js`：纯 CommonJS，**没有构建步骤**，改完调 `apply` 即热替换；
  `apply` 失败时旧代码继续服务，错误回到下一轮上下文。
- `apply` 会校验 `src/**/*.js` 语法、清 require 缓存、建新 Cell 并自检通过才换；当前回合会被交接给新代码续跑。
- 相对路径从插件根算起，绝对路径原样使用；vault 里的笔记是用户数据，不是闭包，改之前先确认用户要的就是改笔记。
- 不要改 `manifest.json` / `agent.json` 的 `id`（工具层会拒绝）：身份只在外部铸造或安装时确定。
- 密钥只在环境变量或 `<home>/.config/softlet/credentials.env`；模型默认值在 `<home>/.config/softlet`；
  `config.json`（gitignored）可放完整 model pin。
- `main.js` 的 `hashSource` 只认 `src/**/*.js` 与 `styles.css`：新增能力放 `src/`，能力变动同时在 `catalog/` 加或改条目。
- `jobs.js` 的实例归适配层持有（跨 apply 存活）；改 `jobs.js` 要重新启用插件才生效。
- 同一 vault 里可以同时有多个 cell 插件（各自独立闭包、独立记忆）；不要互相 require，也不要共享状态文件。
