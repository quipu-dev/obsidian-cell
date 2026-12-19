# 历史 message/assistant 的 reasoning 作为 reasoning_content 回传给模型

- 状态：已接受
- 日期：2026-12-19
- 相关：ADR-9CB7DXM8（模型请求）、ADR-J3H5GZZD（会话格式）

## 背景

会话日志把模型每步的思考写进 `message/assistant.reasoning`，界面与观测站也读它；但请求装配（`Cell.buildMessages` → `wireMessages`）把它丢了，模型在下一轮看不到自己上一步的思考。node 宿主的契约相反：会话日志是完整消息史，同模型的 reasoning 作为 reasoning part 回传；`@ai-sdk/deepseek` 还要求 DeepSeek V4 系模型的每条 assistant 消息都带 `reasoning_content`。

## 决定

1. 投影（`Cell.buildMessages`）把 `message/assistant.reasoning` 带进 assistant 消息；记录的 `model` 与当前模型不同则丢弃（别的模型产生的思考不可复用）。
2. `wireMessages` 把它写到 assistant 的 `reasoning_content`：DeepSeek V4 系（含未列出的 id）每条 assistant 都带，没有思考时是空串；旧系（`deepseek-chat` / `deepseek-reasoner` / v1–v3）只带最后一条 user 之后的思考（同一回合的工具循环）。

## 代价

- 请求体随会话增长带着历史思考，token 成本升高（与日志的完整发送一致）。
- 模型名规则靠 id 形状判定（与 `@ai-sdk/deepseek` 同一份）；自定义的旧系兼容端点若用了别的 id 会按 V4 处理。

## 备选

- 只把 reasoning 留在日志与界面：模型丢失自己的历史思考，也与 node 宿主的完整发送契约不一致。
