description: 图片附件：粘贴或拖入的图片按内容寻址落盘，引用写进会话记录，请求时以 image_url 送入模型（纯文本路由收到稳定占位文本）。

# 附件（图片）

- 存储：`src/host/attachments.js` 的 `AttachmentStore`，目录 `<dataDir>/attachments/`；`sha256:<hex>` 内容寻址、只写一次、永不改写；读路径不重编码。
- 准入（`Cell.admitAttachment(base64, name)`）：校验格式（PNG / JPEG / GIF / WebP，按字节嗅探）、体积上限与宽高上限（常量在 `attachments.js` 顶部），读不出尺寸的坏文件拒绝；同字节二次准入返回同一个引用。
- 引用形状：`{ id, mediaType, bytes, width, height, name? }`，写进 `message/user` 记录的 `images` 字段（普通消息与插话 `steer` 都支持）。
- 请求装配（`Cell.buildMessages` → `Cell.userContentOf`）：没有图片的用户消息保持字符串形状；有图片转为 parts 数组（文本可空，后跟 `image_url` data URL）。当前模型不接收图片（`profile.inputModalities` 不含 image）时收到稳定的占位文本，历史前缀不变。
- 界面：`src/shell/index.js` 在输入区支持粘贴 / 拖入图片，缩略图条显示待发送图片（可移除、可移除失败提示）；`transcript.js` 把用户气泡与插话里的 `images` 画成可点开的缩略图，缺失附件显示占位。
- 清理：清空记忆时同时清空附件目录。
- 离线验证：`node tools/shell-test.js`（附件准入与投影）；`node tools/smoke.js`（真实回合带图片的 image_url 断言）。
