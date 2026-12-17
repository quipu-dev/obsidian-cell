description: agent 的工具面：read / write / edit 读写闭包与 vault，ls 列目录，shell / job 跑命令与后台任务，apply 校验并热替换源码。

# 工具

- 实现在 `src/host/tools.js`，snapshot 级的尺寸上限与前台预算都在同文件常量里。
- `read` 只读文件；列目录用 `ls`（path 可选，默认插件根目录；目录条目带 `/` 后缀）。
- `shell` / `job` 用 `/bin/bash -lc`，进程组隔离；完整日志落 `<vault>/.softlet/<plugin-id>/jobs/`。
- `apply` 的编排在 `main.js`：哈希比源码 → `vm.Script` 语法检查 → 清 require 缓存 → 建新 Cell → 自检失败回滚。
- 工具清单与文案由 `src/tools.js` 的 `TOOL_PROMPTS` 驱动，上下文块里的 `<softlet:tool_catalog>` 从它派生。
