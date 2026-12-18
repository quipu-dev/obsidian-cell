/**
 * 细胞宿主：会话、上下文块、模型回合、工具执行、热替换交接与续跑。
 *
 * 一个 Cell 实例对应一份加载进来的 src 模块图。apply 之后适配层会清掉 require 缓存、
 * 用新模块建一个新 Cell，旧 Cell 被 dispose。回合状态都在会话日志里，所以交接就是
 * 「写 turn/end interrupted reload → 新实例 init 时看到它并续跑」。
 */
const fs = require("fs");
const path = require("path");
const config = require("./config.js");
const { SessionStore, isSessionId } = require("./session.js");
const { buildSystemPrompt, buildContext } = require("./prompt.js");
const { streamChat, errorMessageOf, randomId } = require("./model.js");
const { createTools } = require("./tools.js");

const CELL_STATE_FILE = "cell-state.json";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function isToolRecord(record) {
  return record && record.t === "message/tool";
}

class Cell {
  constructor(options) {
    this.app = options.app;
    this.plugin = options.plugin;
    this.obsidian = options.obsidian;
    this.cellDir = options.cellDir;
    this.vaultDir = options.vaultDir;
    this.dataDir = options.dataDir;
    this.jobs = options.jobs;
    this.host = options.host;
    this.log = options.log || (() => {});

    const identity = readJson(path.join(this.cellDir, "agent.json"));
    const manifest = readJson(path.join(this.cellDir, "manifest.json"));
    this.env = {
      name: typeof identity.name === "string" ? identity.name : "obsidian-cell",
      cellId: typeof identity.id === "string" ? identity.id : "",
      pluginId: typeof manifest.id === "string" ? manifest.id : path.basename(this.cellDir),
      cellDir: this.cellDir,
      vaultDir: this.vaultDir,
      dataDir: this.dataDir
    };

    fs.mkdirSync(this.dataDir, { recursive: true });
    this.stateFile = path.join(this.dataDir, CELL_STATE_FILE);
    this.sessions = new SessionStore(path.join(this.dataDir, "sessions"));
    this.tools = createTools({
      cellDir: this.cellDir,
      dataDir: this.dataDir,
      jobs: this.jobs,
      host: this.host,
      env: this.env
    });
    this.systemPrompt = buildSystemPrompt();
    this.listeners = new Set();
    this.running = false;
    this.disposed = false;
    this.abortController = null;
    this.live = null;
    this.turnId = null;
    this.pendingSteer = [];
    this.sessionId = this.loadCurrentSession();
    this.resolution = config.resolveProfile(this.cellDir);
    this.credential = config.resolveCredential(this.resolution.profile);

    this.onJobExit = (job) => {
      if (this.disposed || job.waited) return;
      const tail = this.jobs.readLog(job.id);
      const text = `<softlet:event kind="job">后台任务 ${job.id}（${job.label}）已结束：${job.status}${job.exitCode === null ? "" : ` exit=${job.exitCode}`}${job.signal ? ` signal=${job.signal}` : ""}\n${tail}</softlet:event>`;
      this.appendNotice(text);
    };
    this.jobs.on("exit", this.onJobExit);

    this.ready = this.init();
  }

  // ---------- 状态 ----------

  loadCurrentSession() {
    const state = readJson(this.stateFile);
    if (typeof state.currentSession === "string" && this.sessions.exists(state.currentSession)) {
      return state.currentSession;
    }
    const id = this.sessions.create();
    writeJson(this.stateFile, { ...state, currentSession: id });
    return id;
  }

  saveCurrentSession(id) {
    writeJson(this.stateFile, { ...readJson(this.stateFile), currentSession: id });
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.log("ui listener error", error);
      }
    }
  }

  records() {
    return this.sessions.read(this.sessionId);
  }

  appendNotice(text, extra = {}) {
    const record = this.sessions.append(this.sessionId, { t: "message/notice", text, ...extra });
    this.emit({ type: "record", record });
    return record;
  }

  // ---------- 初始化与上下文 ----------

  async init() {
    const records = this.records();
    if (!records.some((record) => record.t === "session/prompt")) {
      this.sessions.append(this.sessionId, { t: "session/prompt", text: this.systemPrompt });
    }

    // 上下文块：本轮启动发现摘要变了就追加一条 message/context。
    this.ensureContext();

    // 续跑判定：看最后一个回合边界。
    const boundary = lastTurnBoundary(records);
    if (boundary !== null) {
      let reason;
      if (boundary.type === "ended" && (boundary.record.reason === "reload" || boundary.record.reason === "crash")) {
        reason = boundary.record.reason;
      } else if (boundary.type === "open") {
        reason = "crash";
        const turnId = boundary.record.turnId;
        this.appendUnmatchedToolResults(records, turnId, "结果未知：回合被中断（宿主重启/崩溃）");
        this.sessions.append(this.sessionId, { t: "turn/interrupt", turnId, reason });
      }
      if (reason) {
        this.appendNotice(`上一回合因 ${reason === "reload" ? "热替换" : "崩溃"} 中断，现在继续。`);
        const turnId = boundary.record.turnId;
        this.sessions.append(this.sessionId, { t: "turn/resume", turnId, mode: "auto", reason });
        setTimeout(() => {
          if (!this.disposed) void this.runTurn({ resume: true, turnId, reason });
        }, 30);
      }
    }
  }

  contextBlocks() {
    return buildContext(this.env, this.tools.prompts);
  }

  ensureContext() {
    const { text, digest } = this.contextBlocks();
    const records = this.records();
    let lastDigest;
    for (const record of records) {
      if (record.t === "context/digest") lastDigest = record.digest;
    }
    if (lastDigest === digest) return false;
    const record = this.sessions.append(this.sessionId, {
      t: "message/context",
      name: lastDigest === undefined ? "install" : "update",
      text
    });
    this.sessions.append(this.sessionId, { t: "context/digest", digest });
    this.emit({ type: "record", record });
    return true;
  }

  /** 未配对的工具调用补一条「结果未知」的工具结果，让恢复至多一次。 */
  appendUnmatchedToolResults(records, turnId, note) {
    const answered = new Set();
    for (const record of records) {
      if (isToolRecord(record) && typeof record.toolCallId === "string") answered.add(record.toolCallId);
    }
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const record = records[i];
      if (record.t === "message/assistant" && Array.isArray(record.toolCalls)) {
        for (const call of record.toolCalls) {
          if (call && typeof call.id === "string" && !answered.has(call.id)) {
            this.sessions.append(this.sessionId, {
              t: "message/tool",
              turnId,
              toolCallId: call.id,
              name: call.name || "unknown",
              text: note,
              isError: true
            });
            answered.add(call.id);
          }
        }
        break;
      }
    }
  }

  // ---------- 历史投影 ----------

  buildMessages() {
    const records = this.records();
    const messages = [];
    for (const record of records) {
      if (record.t === "message/context") {
        messages.push({ role: "user", content: record.text });
      } else if (record.t === "message/user") {
        const content = record.steer === true
          ? `<softlet:interjection>\n${record.text}\n</softlet:interjection>`
          : record.text;
        messages.push({ role: "user", content });
      } else if (record.t === "message/notice") {
        messages.push({ role: "user", content: record.text.includes("<softlet:") ? record.text : `【运行时通知】${record.text}` });
      } else if (record.t === "message/assistant") {
        messages.push({
          role: "assistant",
          content: record.text || "",
          ...(Array.isArray(record.toolCalls) && record.toolCalls.length > 0 ? { toolCalls: record.toolCalls } : {})
        });
      } else if (record.t === "message/tool") {
        messages.push({
          role: "tool",
          toolCallId: record.toolCallId,
          content: record.text || ""
        });
      }
    }
    return messages;
  }

  // ---------- 回合 ----------

  async sendUser(text) {
    const value = typeof text === "string" ? text : "";
    if (value.trim() === "") return { ok: false, error: "消息不能为空" };
    if (this.running) return { ok: false, error: "当前回合正在运行" };
    const record = this.sessions.append(this.sessionId, { t: "message/user", text: value });
    this.emit({ type: "record", record });
    void this.runTurn({ user: true });
    return { ok: true };
  }

  stop() {
    if (!this.running || !this.abortController) return false;
    this.abortController.abort();
    return true;
  }

  /** 回合进行中补充一句：写进日志，排在模型下一次请求前送达（包成 interjection 块）。 */
  steer(text) {
    if (!this.running) return { ok: false, error: "没有运行中的回合" };
    const value = typeof text === "string" ? text : "";
    if (value.trim() === "") return { ok: false, error: "消息不能为空" };
    const record = this.sessions.append(this.sessionId, { t: "message/user", text: value, steer: true });
    this.pendingSteer.push(record);
    this.emit({ type: "record", record });
    return { ok: true };
  }

  /** 用户停止或出错中断的回合可以手动继续：不重发 prompt，只续跑同一回合。 */
  continueTurn() {
    if (this.running || this.disposed) return false;
    const records = this.records();
    const boundary = lastTurnBoundary(records);
    if (!boundary || boundary.type !== "ended") return false;
    if (boundary.record.status !== "interrupted") return false;
    const reason = boundary.record.reason;
    if (reason !== "user" && reason !== "error") return false;
    const turnId = boundary.record.turnId;
    this.appendUnmatchedToolResults(records, turnId, "结果未知：回合被中断（用户停止/出错）");
    this.appendNotice("继续上一回合。");
    this.sessions.append(this.sessionId, { t: "turn/resume", turnId, mode: "manual", reason });
    void this.runTurn({ resume: true, turnId, reason });
    return true;
  }

  async runTurn(options = {}) {
    if (this.running || this.disposed) return;
    this.running = true;
    this.abortController = new AbortController();
    this.live = { text: "", reasoning: "", toolCalls: [], activeTool: null };
    let turnId = options.turnId;
    if (!turnId) {
      turnId = randomId("turn");
      this.sessions.append(this.sessionId, { t: "turn/start", turnId });
    }
    this.turnId = turnId;
    this.emit({ type: "turn", running: true, turnId, live: this.live });

    const signal = this.abortController.signal;
    try {
      if (this.resolution.error) throw new Error(this.resolution.error);
      const profile = this.resolution.profile;
      if (this.credential.status !== "configured") {
        throw new Error(this.credential.message || "缺少模型密钥");
      }

      for (;;) {
        if (this.disposed) break;
        this.ensureContext();
        const steerSeqs = this.pendingSteer.map((record) => record.seq);
        this.pendingSteer = [];
        const messages = this.buildMessages();
        this.sessions.append(this.sessionId, { t: "turn/request", turnId, seqs: steerSeqs });
        this.live = { text: "", reasoning: "", toolCalls: [], activeTool: null };
        this.emit({ type: "turn", running: true, turnId, live: this.live });

        const result = await streamChat({
          profile,
          apiKey: this.credential.value,
          sessionId: this.sessionId,
          system: this.systemPrompt,
          messages,
          tools: this.tools.tools,
          signal,
          onDelta: (delta) => {
            if (this.live) {
              if (delta.type === "text") this.live.text += delta.text;
              else this.live.reasoning += delta.text;
            }
            this.emit({ type: "delta", delta });
          }
        });

        const assistant = this.sessions.append(this.sessionId, {
          t: "message/assistant",
          turnId,
          text: result.text,
          ...(result.reasoning === "" ? {} : { reasoning: result.reasoning }),
          ...(result.toolCalls.length > 0 ? { toolCalls: result.toolCalls } : {}),
          model: profile.model,
          ...(result.usage ? { usage: result.usage } : {})
        });
        this.emit({ type: "record", record: assistant });
        this.live = { text: "", reasoning: "", toolCalls: result.toolCalls, activeTool: null };

        if (result.toolCalls.length === 0) {
          this.sessions.append(this.sessionId, { t: "turn/end", turnId, status: "done" });
          this.pendingSteer = [];
          this.running = false;
          this.emit({ type: "turn", running: false });
          return;
        }

        let handoff = false;
        for (const call of result.toolCalls) {
          if (this.disposed) break;
          this.emit({ type: "tool", call, phase: "running" });
          let output;
          const tool = this.tools.byName.get(call.name);
          if (!tool) {
            output = { text: `未知工具：${call.name}`, isError: true };
          } else {
            try {
              const raw = await tool.run(call.arguments || {}, { signal, turnId, sessionId: this.sessionId });
              output = typeof raw === "string" ? { text: raw, isError: false } : { text: raw.text ?? "", isError: raw.isError === true, handoff: raw.handoff === true };
            } catch (error) {
              output = { text: errorMessageOf(error), isError: true };
            }
          }
          const toolRecord = this.sessions.append(this.sessionId, {
            t: "message/tool",
            turnId,
            toolCallId: call.id,
            name: call.name,
            text: output.text,
            ...(output.isError ? { isError: true } : {})
          });
          this.emit({ type: "record", record: toolRecord });
          this.emit({ type: "tool", call, phase: "done", isError: output.isError === true });
          if (output.handoff) {
            handoff = true;
            break;
          }
        }
        if (handoff) {
          // 交接：写出回合终点，再让适配层换上新模块；新 Cell 的 init 会看到它并续跑。
          this.sessions.append(this.sessionId, { t: "turn/end", turnId, status: "interrupted", reason: "reload" });
          this.pendingSteer = [];
          this.running = false;
          this.emit({ type: "turn", running: false });
          try {
            await this.host.swap();
            return; // 旧实例到此为止
          } catch (error) {
            this.running = true;
            this.appendNotice(`热替换失败：${errorMessageOf(error)}；继续用旧代码运行。`);
            this.sessions.append(this.sessionId, { t: "turn/resume", turnId, mode: "auto", reason: "apply-failed" });
            this.emit({ type: "turn", running: true, turnId, live: this.live });
            continue;
          }
        }
      }
    } catch (error) {
      const aborted = error && error.name === "AbortError";
      if (this.disposed && aborted) {
        // 宿主卸载期间被中止：留着未闭合回合，下次启动按 crash 处理
        this.running = false;
        return;
      }
      if (aborted) {
        this.appendNotice("回合被用户停止。");
        this.sessions.append(this.sessionId, { t: "turn/end", turnId, status: "interrupted", reason: "user" });
      } else {
        const message = errorMessageOf(error);
        this.log("turn error", message);
        this.appendNotice(`本轮失败：${message}`);
        this.sessions.append(this.sessionId, { t: "turn/end", turnId, status: "interrupted", reason: "error" });
      }
      this.pendingSteer = [];
      this.running = false;
      this.emit({ type: "turn", running: false });
    }
  }

  // ---------- 会话管理 ----------

  newSession() {
    if (this.running) return false;
    const id = this.sessions.create();
    this.sessionId = id;
    this.saveCurrentSession(id);
    const records = this.records();
    this.sessions.append(id, { t: "session/prompt", text: this.systemPrompt });
    this.ensureContext();
    this.emit({ type: "reset" });
    return true;
  }

  selectSession(id) {
    if (this.running) return false;
    if (!isSessionId(id) || !this.sessions.exists(id)) return false;
    this.sessionId = id;
    this.saveCurrentSession(id);
    this.ensureContext();
    this.emit({ type: "reset" });
    return true;
  }

  renameSession(id, title) {
    if (!isSessionId(id) || !this.sessions.exists(id)) return false;
    try {
      this.sessions.rename(id, title);
    } catch {
      return false;
    }
    this.emit({ type: "reset" });
    return true;
  }

  deleteSession(id) {
    if (this.running) return false;
    if (!isSessionId(id) || !this.sessions.exists(id)) return false;
    const remaining = this.sessions.list().filter((entry) => entry.id !== id);
    this.sessions.delete(id);
    if (this.sessionId === id) {
      if (remaining.length > 0) {
        this.sessionId = remaining[0].id;
      } else {
        this.sessionId = this.sessions.create();
        this.sessions.append(this.sessionId, { t: "session/prompt", text: this.systemPrompt });
      }
      this.saveCurrentSession(this.sessionId);
      this.ensureContext();
    }
    this.emit({ type: "reset" });
    return true;
  }

  /** 模型配置变了（pin 写入/清除、机器默认变化）：重读解析并通知界面。 */
  refreshConfig() {
    this.resolution = config.resolveProfile(this.cellDir);
    this.credential = config.resolveCredential(this.resolution.profile);
    this.emit({ type: "reset" });
    return { profile: this.resolution.profile, source: this.resolution.source, error: this.resolution.error };
  }

  clearMemory() {
    if (this.running) return false;
    for (const entry of this.sessions.list()) this.sessions.delete(entry.id);
    try {
      fs.rmSync(path.join(this.dataDir, "attachments"), { recursive: true, force: true });
    } catch { /* ignore */ }
    const id = this.sessions.create();
    this.sessionId = id;
    this.saveCurrentSession(id);
    this.sessions.append(id, { t: "session/prompt", text: this.systemPrompt });
    this.ensureContext();
    this.emit({ type: "reset" });
    return true;
  }

  // ---------- 生命周期 ----------

  dispose(reason = "unload") {
    if (this.disposed) return;
    this.disposed = true;
    this.jobs.off("exit", this.onJobExit);
    if (this.running && this.abortController) {
      try { this.abortController.abort(); } catch { /* ignore */ }
      // 不写 turn/end：未闭合回合留给下次启动按 crash 或 reload 续跑。
    }
  }

  viewModel() {
    const records = this.records();
    const sessions = this.sessions.list().map((entry) => ({
      ...entry,
      title: entry.id === this.sessionId ? (entry.title === "新会话" ? "新会话" : entry.title) : entry.title
    }));
    const boundary = lastTurnBoundary(records);
    const canContinue =
      !this.running &&
      boundary !== null &&
      boundary.type === "ended" &&
      boundary.record.status === "interrupted" &&
      (boundary.record.reason === "user" || boundary.record.reason === "error");
    const delivered = new Set();
    for (const record of records) {
      if (record.t === "turn/request" && Array.isArray(record.seqs)) {
        for (const seq of record.seqs) delivered.add(seq);
      }
    }
    const pendingSteerSeqs = records
      .filter((record) => record.t === "message/user" && record.steer === true && !delivered.has(record.seq))
      .map((record) => record.seq);
    let lastUsage;
    for (const record of records) {
      if (record.t === "message/assistant" && record.usage) lastUsage = record.usage;
    }
    return {
      env: this.env,
      profile: this.resolution.profile,
      profileSource: this.resolution.source,
      profileError: this.resolution.error,
      credentialStatus: this.credential.status,
      credentialMessage: this.credential.message,
      sessionId: this.sessionId,
      sessions,
      records,
      running: this.running,
      turnId: this.turnId,
      live: this.live,
      tools: this.tools.names,
      canContinue,
      pendingSteerSeqs,
      lastUsage,
      contextWindow: this.resolution.profile.contextWindow
    };
  }
}

/**
 * 找最后一个回合边界：
 *   { type: "open", record }  最后边界是 turn/start 或 turn/resume —— 崩溃/卸载留下的未闭合回合
 *   { type: "ended", record } 最后边界是 turn/end
 *   null                      还没有任何回合
 */
function lastTurnBoundary(records) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i];
    if (record.t === "turn/end") return { type: "ended", record };
    if (record.t === "turn/start" || record.t === "turn/resume") return { type: "open", record };
    if (record.t === "turn/interrupt") return { type: "ended", record: { ...record, reason: "crash" } };
  }
  return null;
}

module.exports = { Cell };
