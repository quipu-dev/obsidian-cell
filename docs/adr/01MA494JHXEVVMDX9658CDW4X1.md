# apply 交接在途回合：至多一次续跑，不重发 prompt

- 状态：已接受
- 日期：2026-12-18
- 相关：ADR-J75MM29T（换代）、ADR-N4P1MQC9（提示词冻结）、ADR-PT34BZ9M（事件与 silent）

## 背景

回合运行中调用 `apply` 是常态；换代码会销毁旧 `Cell`，但回合状态都在会话日志里。

## 决定

- `apply` 工具返回 `handoff`；回合循环写 `turn/end {turnId, status:"interrupted", reason:"reload"}` 后调 `host.swap()`。
- 新 `Cell` 的 `init` 看到最后一个边界是 `reload`：追加一条 `silent` 的 notice（只给读者，不进模型）+ `turn/resume {mode:"auto", reason:"reload"}`，继续同一回合，不重发 prompt。
- 未配对的工具调用补一条「结果未知」的工具结果，恢复至多一次。

## 代价

- 恢复是至多一次，不保证恰好一次；没有事务。
- 连续两次 `apply` 由最后一代接手（新 `init` 看到的边界仍是 `reload`）。

## 备选

- 打断回合，等用户说「继续」：多一次交互。
- 重发 prompt：整段前缀缓存失效。
