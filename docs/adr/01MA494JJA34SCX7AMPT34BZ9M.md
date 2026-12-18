# 后台任务事件写 message/context(event)；热替换续跑的 notice 带 silent

- 状态：已接受
- 日期：2026-12-18
- 相关：ADR-J3H5GZZD（会话格式）、ADR-N4P1MQC9（提示词冻结）

## 背景

后台任务结束原先写成 `message/notice`（文本里包 `<softlet:event kind="job">`）；热替换续跑的通知每条都进模型上下文。契约里的写法是：一次发生的事实是 `message/context` 的 `event` 模式；silent 通知只给读者。

## 决定

- 后台任务结束写 `message/context { block: "job", mode: "event" }`（正文包 `<softlet:event kind="job">`），不淘汰同名块、不带 `digest`/`names`。
- `message/notice` 支持 `silent: true`：转录照常显示，模型投影跳过；热替换续跑（`reason:"reload"`）的 notice 为 silent。
- 其余通知的模型侧包装措辞统一为「（运行时通知）」。

## 代价

- `event` 记录与同名块共用 `message/context` 词表，读取方要按 `mode` 区分。
- 旧会话里的 job 通知还是 `message/notice` 形状（不改写历史）。

## 备选

- 继续用 `notice` 承载事件：转录显示成普通通知行，与 node 宿主不一致。
