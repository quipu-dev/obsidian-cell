description: agent 的工具面：read / write / edit 读写闭包与 vault，shell / job 跑命令与后台任务，apply 校验并热替换源码。

# 工具

- 实现在 `src/host/tools.js`，snapshot 级的尺寸上限与前台预算都在同文件常量里。
- `read` 只读文件；列目录用 `shell`（例如 `ls`）。
- `shell` / `job` 用 `/bin/bash -lc`，进程组隔离；完整日志落 `<vault>/.softlet/<plugin-id>/jobs/`。
- `apply` 的校验、换代、交接与回滚见 `catalog/apply.md`。
- 工具清单与文案由 `src/host/tools.js` 的 `TOOL_PROMPTS` 驱动，上下文块里的 `<softlet:tool_catalog>` 从它派生。
