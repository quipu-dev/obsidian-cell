/**
 * 会话记忆：`<dataDir>/sessions/<id>/session.jsonl`，记录只增不改，明文。
 *
 * 与 node 宿主细胞同一个会话格式（`@softlet/session`）：首行是 header
 *   { type: "session", format, id, instanceId, createdAt }
 * 其后每行一条记录 { type, seq, time, data }；`sessions/current` 指向当前会话 id。
 * 记录词表与字段形状同 node 宿主：
 *   session/prompt     冻住的系统提示词（data.text）
 *   message/context    一个上下文块（data.block / text / mode load|update / digest / names?）
 *   message/user       用户消息（data.text / steer?）
 *   turn/start         回合开启（data.turnId / text?）
 *   turn/user          本回合的用户输入（data.text）
 *   assistant/partial  流式草稿（data.runId / draftId / text / thinking）
 *   message/assistant  模型消息（data.text / reasoning / toolCalls / model / draftId）
 *   tool/call          一次工具调用（data.name / arguments / toolCallId）
 *   tool/result        一次工具结果（data.name / ok / preview / toolCallId）
 *   message/tool       对话里的工具消息（data.toolCallId / name / text / isError?）
 *   usage              一次模型调用用量（data.input / output / total / cacheRead? / reasoning? / model）
 *   turn/request       一次模型请求前的凭据（data.turnId / seqs 是本次带走的插话）
 *   turn/assistant     回合的最终回答（data.text）
 *   turn/end           回合结束（data.turnId / status done|interrupted / reason?）
 *   turn/interrupt     崩溃后补写的中断标记（data.turnId / reason）
 *   turn/resume        续跑（data.turnId / mode auto|manual / reason）
 *   session/title      会话标题（data.title）
 *   message/notice     运行时通知（data.text）
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/** 与 `@softlet/session` 的 SESSION_FORMAT 同一个字面量：词表变了才铸新 id。 */
const SESSION_FORMAT = "01M9G0FKZQBHMSQ8QB0W9TFJ1C";
const FILE_NAME = "session.jsonl";
const CURRENT_POINTER = "current";
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function newSessionId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  return `s-${stamp}-${crypto.randomBytes(2).toString("hex")}`;
}

function isSessionId(id) {
  return typeof id === "string" && SESSION_ID.test(id) && id !== "." && id !== "..";
}

/** 显式改名（session/title）优先；没有标题就是「新会话」。 */
function titleOf(records) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i];
    if (
      record.type === "session/title" &&
      record.data &&
      typeof record.data.title === "string" &&
      record.data.title.trim() !== ""
    ) {
      return record.data.title.trim();
    }
  }
  return "新会话";
}

/** 从第一句用户输入取标题：压平空白，按码点截断。 */
function sessionTitle(text, limit = 20) {
  const collapsed = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  if (collapsed === "") return "";
  const points = Array.from(collapsed);
  return points.length <= limit ? collapsed : `${points.slice(0, limit).join("")}…`;
}

class SessionStore {
  constructor(dataDir, instanceId) {
    this.dir = path.join(dataDir, "sessions");
    this.instanceId = typeof instanceId === "string" ? instanceId : "";
    fs.mkdirSync(this.dir, { recursive: true });
  }

  dirOf(id) {
    if (!isSessionId(id)) throw new Error(`非法 session id：${String(id)}`);
    return path.join(this.dir, id);
  }

  fileOf(id) {
    return path.join(this.dirOf(id), FILE_NAME);
  }

  exists(id) {
    try {
      return fs.existsSync(this.fileOf(id));
    } catch {
      return false;
    }
  }

  /** 当前会话 id：读 `sessions/current`，指向的文件不在了就当没有。 */
  current() {
    let id;
    try {
      id = fs.readFileSync(path.join(this.dir, CURRENT_POINTER), "utf8").trim();
    } catch {
      return undefined;
    }
    return isSessionId(id) && this.exists(id) ? id : undefined;
  }

  setCurrent(id) {
    if (!isSessionId(id) || !this.exists(id)) throw new Error(`会话不存在：${String(id)}`);
    fs.writeFileSync(path.join(this.dir, CURRENT_POINTER), `${id}\n`, "utf8");
  }

  create() {
    let id = newSessionId();
    while (this.exists(id)) id = newSessionId();
    fs.mkdirSync(this.dirOf(id), { recursive: true });
    const header = { type: "session", format: SESSION_FORMAT, id, instanceId: this.instanceId, createdAt: Date.now() };
    fs.writeFileSync(this.fileOf(id), `${JSON.stringify(header)}\n`, "utf8");
    this.setCurrent(id);
    return id;
  }

  list() {
    let names = [];
    try {
      names = fs
        .readdirSync(this.dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && isSessionId(entry.name))
        .map((entry) => entry.name);
    } catch {
      return [];
    }
    const list = [];
    for (const id of names) {
      let stat;
      try {
        stat = fs.statSync(this.fileOf(id));
      } catch {
        continue;
      }
      list.push({ id, title: titleOf(this.read(id)), mtime: stat.mtimeMs, size: stat.size });
    }
    list.sort((a, b) => b.mtime - a.mtime);
    return list;
  }

  read(id) {
    let raw;
    try {
      raw = fs.readFileSync(this.fileOf(id), "utf8");
    } catch {
      return [];
    }
    const records = [];
    let first = true;
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        first = false;
        continue;
      }
      if (first) {
        first = false;
        if (parsed && parsed.type === "session") continue;
      }
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof parsed.type === "string" &&
        typeof parsed.seq === "number" &&
        parsed.data &&
        typeof parsed.data === "object" &&
        !Array.isArray(parsed.data)
      ) {
        records.push(parsed);
      }
    }
    return records;
  }

  nextSeq(id) {
    const records = this.read(id);
    const last = records.length > 0 ? records[records.length - 1].seq : 0;
    return (typeof last === "number" ? last : records.length) + 1;
  }

  append(id, type, data) {
    const record = { type, seq: this.nextSeq(id), time: Date.now(), data: data || {} };
    fs.appendFileSync(this.fileOf(id), `${JSON.stringify(record)}\n`, "utf8");
    return record;
  }

  rename(id, title) {
    const value = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (value === "") throw new Error("标题不能为空");
    return this.append(id, "session/title", { title: value });
  }

  delete(id) {
    try {
      fs.rmSync(this.dirOf(id), { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

module.exports = { SessionStore, titleOf, sessionTitle, isSessionId, SESSION_FORMAT };
