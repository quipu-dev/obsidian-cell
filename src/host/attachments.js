/**
 * 图片附件存储：模型看过的字节，在准入那一刻冻结。
 *
 * 路径不是持久的引用——背后的文件可以改、可以移走，转写里的「看 img.png」会在
 * 每次请求时重建出不同的过去。准入的图片按内容寻址、不可变，所以「模型看到了什么」
 * 只由会话日志决定。准入时校验格式与尺寸，存原始字节（不做重编码），读路径永不改写。
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/** 源限制：准入前先看大小与格式，解压炸弹与坏文件直接拒绝。 */
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_EDGE = 16_384;

const ID_RE = /^sha256:[0-9a-f]{64}$/;

/** 按字节嗅探媒体类型；只接受模型路由常见的四种格式。 */
function mediaTypeOfBuffer(data) {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 6) {
    const head = data.subarray(0, 6).toString("ascii");
    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString("ascii") === "RIFF" &&
    data.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return undefined;
}

/** 从字节读宽高；读不出来返回 undefined（坏文件拒绝准入）。 */
function dimensionsOf(data, mediaType) {
  try {
    if (mediaType === "image/png" && data.length >= 24) {
      return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
    }
    if (mediaType === "image/gif" && data.length >= 10) {
      return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
    }
    if (mediaType === "image/webp" && data.length >= 30) {
      const chunk = data.subarray(12, 16).toString("ascii");
      if (chunk === "VP8X") {
        const width = 1 + (data[24] | (data[25] << 8) | (data[26] << 16));
        const height = 1 + (data[27] | (data[28] << 8) | (data[29] << 16));
        return { width, height };
      }
      if (chunk === "VP8 ") {
        return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
      }
      if (chunk === "VP8L") {
        const b0 = data[21], b1 = data[22], b2 = data[23], b3 = data[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width, height };
      }
      return undefined;
    }
    if (mediaType === "image/jpeg") {
      let offset = 2;
      while (offset + 9 < data.length) {
        if (data[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = data[offset + 1];
        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          const height = data.readUInt16BE(offset + 5);
          const width = data.readUInt16BE(offset + 7);
          return { width, height };
        }
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
          offset += 2;
          continue;
        }
        const length = data.readUInt16BE(offset + 2);
        if (length < 2) return undefined;
        offset += 2 + length;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 一个已准入附件的引用（写进会话记录的那份，不含字节）。 */
function describeRef(id, mediaType, bytes, width, height, name) {
  return {
    id,
    mediaType,
    bytes,
    width,
    height,
    ...(typeof name === "string" && name !== "" ? { name } : {})
  };
}

class AttachmentStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  pathOf(id) {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new Error(`非法附件 id：${String(id)}`);
    return path.join(this.dir, id.slice("sha256:".length));
  }

  has(id) {
    try {
      return fs.statSync(this.pathOf(id)).isFile();
    } catch {
      return false;
    }
  }

  /**
   * 准入一张图片：校验格式/尺寸 → 内容寻址 → 幂等落盘 → 返回引用。
   * 同字节第二次准入拿到同一个 id；不重写已有文件。
   */
  admit(data, name) {
    // 界面传上来的可能是 base64 字符串（data URL 或裸 base64）：按 base64 解码后再嗅探。
    let buffer;
    if (Buffer.isBuffer(data)) buffer = data;
    else if (typeof data === "string") {
      const raw = data.includes(";base64,") ? data.slice(data.indexOf(";base64,") + 8) : data;
      buffer = Buffer.from(raw, "base64");
    } else if (data instanceof Uint8Array) buffer = Buffer.from(data);
    else buffer = Buffer.alloc(0);
    if (buffer.length === 0) throw new Error("图片为空");
    if (buffer.length > MAX_SOURCE_BYTES) throw new Error(`图片太大（上限 ${MAX_SOURCE_BYTES} 字节）`);
    const mediaType = mediaTypeOfBuffer(buffer);
    if (mediaType === undefined) throw new Error("不支持的图片格式（只接受 PNG / JPEG / GIF / WebP）");
    const dims = dimensionsOf(buffer, mediaType);
    if (dims === undefined || dims.width <= 0 || dims.height <= 0) throw new Error("读不出图片尺寸（文件可能损坏）");
    if (dims.width > MAX_EDGE || dims.height > MAX_EDGE) throw new Error(`图片尺寸太大（上限 ${MAX_EDGE}px）`);
    const id = `sha256:${crypto.createHash("sha256").update(buffer).digest("hex")}`;
    const target = this.pathOf(id);
    if (!this.has(id)) {
      const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, buffer);
      fs.renameSync(tmp, target);
    }
    return describeRef(id, mediaType, buffer.length, dims.width, dims.height, name);
  }

  read(id) {
    return fs.readFileSync(this.pathOf(id));
  }

  mediaTypeOf(id) {
    const data = this.read(id);
    return mediaTypeOfBuffer(data) || "application/octet-stream";
  }

  /** 给界面画图用的 data URL；附件不存在返回空串。 */
  dataUrl(id) {
    try {
      const data = this.read(id);
      return `data:${mediaTypeOfBuffer(data) || "application/octet-stream"};base64,${data.toString("base64")}`;
    } catch {
      return "";
    }
  }

  clear() {
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    fs.mkdirSync(this.dir, { recursive: true });
  }
}

module.exports = {
  AttachmentStore,
  mediaTypeOfBuffer,
  dimensionsOf,
  MAX_SOURCE_BYTES,
  MAX_EDGE
};
