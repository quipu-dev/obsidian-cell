description: 细胞的开发与验收工具：新建 cell（cell-new）、契约检查（cell-check）、脱离验证（cell-detach）、离线冒烟（smoke）、外壳离线测试（shell-test）、边界检查（check-boundary）、决策记录检查（adr-check）。

# 开发工具（tools/）

- `node tools/cell-new.js <target> [--name name] [--vault vaultDir] [--copy] [--from template] [--no-git]`：
  从模板复制闭包、铸新 cell id 与 plugin id、改 manifest/agent/main.js、替换文本里的旧身份、
  git init 基线提交、契约检查，可选安装进 vault 的 `.obsidian/plugins/`（默认符号链接）。
- `node tools/cell-check.js [cellDir] [--live] [--obsidian url]`：必需文件、身份一致（`manifest.id = softlet-<agent.id 前 8 位>`、`main.js` 的 `PLUGIN_ID`）、语法、边界、catalog description；`--live` 经 CDP 验证插件已加载、`loadError` 为空、cell 就绪。
- `node tools/cell-detach.js <newVaultDir> [--cell dir]`：把 cell 复制成新 vault 的插件目录（同 id、无记忆），
  校验契约与「文本里没有源路径引用」，证明脱离源位置也能活。
- `node tools/smoke.js`：无 Obsidian 的离线冒烟（本地 stub 模型服务器）：真实回合 + `read` 工具、
  上下文块（最新声明、`<softlet:machine>`/`<softlet:cell>` 标签、工具目录 names 与 change）、
  会话文件是 node 宿主格式、回合中插话、图片附件 image_url、后台任务 event 记录、崩溃未闭合回合续跑、
  停止后手动继续、热替换续跑 notice 为 silent、历史思考记录回传（`reasoning_content`、跨模型丢弃与旧系规则）。
- `node tools/shell-test.js`：无 Obsidian 的外壳测试（极简 DOM stub）：回合投影、折叠与增量渲染、
  用量投影、任务辅助函数、会话搜索、工具行分段、附件存储与图片投影。
- `node tools/check-boundary.js`：单独的 stage/shell 边界检查（apply 时同一份实现）。
- `node tools/adr-check.js [root]`：决策记录检查（`docs/adr/` 的文件名 ULID、日期与文件名一致、状态与标题、`ADR-<末八位>` 引用都能解析、无旧式编号引用）。
