/**
 * 会话记忆：dataDir/sessions/<id>.jsonl，记录只增不改，明文。
 *
 * 记录形状（每条带 seq 与 UTC 时间戳 ts）：
 *   session/prompt     冻住的系统提示词
 *   message/context    一条上下文块（name 标明哪一块，text 是渲染后的整段）
 *   context/digest     已送达上下文块的摘要，用来判断要不要发 update
 *   message/user       用户消息
 *   message/assistant  模型消息（text / reasoning / toolCalls / model）
 *   message/tool       工具结果（toolCallId / name / text / isError）
 *   message/notice     运行时通知（错误、中断、续跑说明），投影为 user 消息
 *   turn/start         回合开启
 *   turn/request       一次模型请求前的凭据（seqs 是本次带走的插话，当前为空）
 *   turn/end           回合结束（status done|interrupted，reason）
 *   turn/interrupt     崩溃后补写的中断标记
 *   turn/resume        续跑（mode auto|manual，reason）
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function nowIso() {
  return new Date().toISOString();
}

function newSessionId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  return `s-${stamp}-${crypto.randomBytes(2).toString("hex")}`;
}

function isSessionId(id) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9_-]{2,80}$/i.test(id);
}

function titleOf(records) {
  // 显式改名（session/title）优先于从第一条用户消息推出的标题
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i];
    if (record.t === "session/title" && typeof record.title === "string" && record.title.trim() !== "") {
      return record.title.trim();
    }
  }
  for (const record of records) {
    if (record.t === "message/user" && typeof record.text === "string" && record.steer !== true) {
      const flat = record.text.replace(/\s+/g, " ").trim();
      if (flat !== "") return flat.length > 24 ? `${flat.slice(0, 24)}…` : flat;
    }
  }
  return "新会话";
}

class SessionStore {
  constructor(sessionsDir) {
    this.dir = sessionsDir;
    fs.mkdirSync(this.dir, { recursive: true });
    this.seqCache = new Map();
  }

  fileOf(id) {
    if (!isSessionId(id)) throw new Error(`非法 session id：${String(id)}`);
    return path.join(this.dir, `${id}.jsonl`);
  }

  exists(id) {
    try {
      return fs.existsSync(this.fileOf(id));
    } catch {
      return false;
    }
  }

  create() {
    const id = newSessionId();
    const file = this.fileOf(id);
    if (fs.existsSync(file)) return this.create();
    fs.writeFileSync(file, "", "utf8");
    this.seqCache.set(id, 0);
    return id;
  }

  list() {
    let entries = [];
    try {
      entries = fs.readdirSync(this.dir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      return [];
    }
    const list = entries.map((name) => {
      const id = name.slice(0, -".jsonl".length);
      const file = path.join(this.dir, name);
      const stat = fs.statSync(file);
      return { id, title: titleOf(this.read(id)), mtime: stat.mtimeMs, size: stat.size };
    });
    list.sort((a, b) => b.mtime - a.mtime);
    return list;
  }

  read(id) {
    const file = this.fileOf(id);
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      return [];
    }
    const records = [];
    for (const line of raw.split("\n")) {
      const trimmedLine = line.trim();
      if (trimmedLine === "") continue;
      try {
        const record = JSON.parse(trimmedLine);
        if (record && typeof record === "object" && typeof record.t === "string") records.push(record);
      } catch {
        // 崩溃留下的半行：跳过，不影响其余记录
      }
    }
    return records;
  }

  nextSeq(id) {
    if (!this.seqCache.has(id)) {
      const records = this.read(id);
      const last = records.length > 0 ? records[records.length - 1].seq : 0;
      this.seqCache.set(id, typeof last === "number" ? last : records.length);
    }
    const next = this.seqCache.get(id) + 1;
    this.seqCache.set(id, next);
    return next;
  }

  append(id, record) {
    const full = { seq: this.nextSeq(id), ts: nowIso(), ...record };
    fs.appendFileSync(this.fileOf(id), `${JSON.stringify(full)}\n`, "utf8");
    return full;
  }

  rename(id, title) {
    const value = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (value === "") throw new Error("标题不能为空");
    return this.append(id, { t: "session/title", title: value });
  }

  delete(id) {
    try {
      fs.rmSync(this.fileOf(id), { force: true });
    } catch {
      // ignore
    }
    this.seqCache.delete(id);
  }
}

module.exports = { SessionStore, titleOf, isSessionId, nowIso };
