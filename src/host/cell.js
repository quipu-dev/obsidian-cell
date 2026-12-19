/**
 * 细胞宿主：会话、上下文块、模型回合、工具执行、热替换交接与续跑。
 *
 * 一个 Cell 实例对应一份加载进来的 src 模块图。apply 之后适配层会清掉 require 缓存、
 * 用新模块建一个新 Cell，旧 Cell 被 dispose。回合状态都在会话日志里，所以交接就是
 * 「写 turn/end interrupted reload → 新实例 init 时看到它并续跑」。
 *
 * 会话日志用与 node 宿主细胞同一个格式（`src/host/session.js`）：header 行 +
 * `{type, seq, time, data}` 记录；记录词表同 `@softlet/session`。
 */
const fs = require("fs");
const path = require("path");
const config = require("./config.js");
const { SessionStore, isSessionId, sessionTitle } = require("./session.js");
const { buildSystemPrompt, buildBlocks, renderBlock, blockDigest } = require("./prompt.js");
const { streamChat, errorMessageOf, randomId } = require("./model.js");
const { createTools } = require("./tools.js");
const { AttachmentStore } = require("./attachments.js");

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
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
    this.sessions = new SessionStore(this.dataDir, this.env.pluginId);
    this.attachments = new AttachmentStore(path.join(this.dataDir, "attachments"));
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
      this.appendEvent("job", text);
    };
    this.jobs.on("exit", this.onJobExit);

    this.ready = this.init();
  }

  // ---------- 状态 ----------

  loadCurrentSession() {
    const current = this.sessions.current();
    if (current !== undefined) return current;
    return this.sessions.create();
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
    const record = this.sessions.append(this.sessionId, "message/notice", { text, ...extra });
    this.emit({ type: "record", record });
    return record;
  }

  /** 一次发生的事实（例如后台任务结束）：message/context 的 event 模式，不淘汰同名块。 */
  appendEvent(block, text, extra = {}) {
    const record = this.sessions.append(this.sessionId, "message/context", {
      block,
      text,
      mode: "event",
      ...extra
    });
    this.emit({ type: "record", record });
    return record;
  }

  // ---------- 初始化与上下文 ----------

  async init() {
    const records = this.records();
    if (!records.some((record) => record.type === "session/prompt")) {
      this.sessions.append(this.sessionId, "session/prompt", { text: this.systemPrompt });
    }

    // 上下文块：摘要变了就追加一条同名块的 message/context（load 或 update）。
    this.ensureContext();

    // 续跑判定：看最后一个回合边界。
    const boundary = lastTurnBoundary(records);
    if (boundary !== null) {
      let reason;
      const boundaryReason = boundary.record.data.reason;
      if (boundary.type === "ended" && (boundaryReason === "reload" || boundaryReason === "crash")) {
        reason = boundaryReason;
      } else if (boundary.type === "open") {
        reason = "crash";
        const turnId = boundary.record.data.turnId;
        this.appendUnmatchedToolResults(records, turnId, "结果未知：回合被中断（宿主重启/崩溃）");
        this.sessions.append(this.sessionId, "turn/interrupt", { turnId, reason });
      }
      if (reason) {
        this.appendNotice(
          `上一回合因 ${reason === "reload" ? "热替换" : "崩溃"} 中断，现在继续。`,
          reason === "reload" ? { silent: true } : {}
        );
        const turnId = boundary.record.data.turnId;
        this.sessions.append(this.sessionId, "turn/resume", { turnId, mode: "auto", reason });
        setTimeout(() => {
          if (!this.disposed) void this.runTurn({ resume: true, turnId, reason });
        }, 30);
      }
    }
  }

  /** 当前上下文块（身份、约定、工具目录）。 */
  contextBlocks() {
    return buildBlocks(this.env, this.tools.prompts);
  }

  /** 每个块：没有就 load，正文摘要变了就 update；摘要相同不动。 */
  ensureContext() {
    const blocks = this.contextBlocks();
    const held = new Map();
    for (const record of this.records()) {
      if (record.type !== "message/context") continue;
      const data = record.data || {};
      const name = data.block;
      if (typeof name === "string" && name !== "" && data.mode !== "event") held.set(name, data);
    }
    const appended = [];
    for (const block of blocks) {
      const digest = blockDigest(block.body);
      const previous = held.get(block.name);
      if (previous !== undefined && previous.digest === digest) continue;
      const mode = previous === undefined ? "load" : "update";
      // 替换时把集合的变化写进正文开头（移除的条目在正文里看不见）。
      const change = previous === undefined ? undefined : nameChange(previous.names, block.names);
      const summary = summaryOf(change);
      const body = summary === "" ? block.body : `${summary}\n${block.body}`;
      const record = this.sessions.append(this.sessionId, "message/context", {
        block: block.name,
        text: renderBlock(block.name, body, mode),
        mode,
        digest,
        ...(block.names === undefined ? {} : { names: block.names }),
        ...(change === undefined ? {} : { change })
      });
      appended.push(record);
    }
    for (const record of appended) this.emit({ type: "record", record });
    return appended.length > 0;
  }

  /** 未配对的工具调用补一条「结果未知」的工具结果，让恢复至多一次。 */
  appendUnmatchedToolResults(records, turnId, note) {
    const answered = new Set();
    for (const record of records) {
      if (
        (record.type === "tool/result" || record.type === "message/tool") &&
        typeof record.data.toolCallId === "string"
      ) {
        answered.add(record.data.toolCallId);
      }
    }
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const record = records[i];
      if (record.type === "message/assistant" && Array.isArray(record.data.toolCalls)) {
        for (const call of record.data.toolCalls) {
          if (call && typeof call.id === "string" && !answered.has(call.id)) {
            const name = call.name || "unknown";
            this.sessions.append(this.sessionId, "tool/result", { name, ok: false, preview: note, toolCallId: call.id });
            this.sessions.append(this.sessionId, "message/tool", {
              toolCallId: call.id,
              name,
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

  /** 当前路由是否收图片：profile 声明了 inputModalities 且不含 image 就是纯文本路由。 */
  visionEnabled() {
    const modalities = this.resolution.profile.inputModalities;
    return !Array.isArray(modalities) || modalities.includes("image");
  }

  /** 没送图的占位文本（稳定措辞，保证历史前缀不因路由变化而改）。 */
  omittedImageText(ref) {
    return `[图片已省略：当前模型不接收图片（${ref.mediaType}，${ref.width}×${ref.height}）]`;
  }

  /**
   * 用户消息的 wire 形状：没有图片就是原字符串（已有会话的请求前缀不变）；
   * 有图片则转成 parts 数组。纯文本路由拿到稳定的占位文本。
   */
  userContentOf(text, images) {
    if (!Array.isArray(images) || images.length === 0) return { content: text };
    const parts = [];
    if (typeof text === "string" && text !== "") parts.push({ type: "text", text });
    for (const ref of images) {
      const url = this.visionEnabled() ? this.attachments.dataUrl(ref.id) : "";
      if (url === "") {
        parts.push({ type: "text", text: this.omittedImageText(ref) });
        continue;
      }
      parts.push({ type: "image_url", image_url: { url } });
    }
    return { content: parts };
  }

  /** 准入一张图片（来自界面粘贴/拖入）：返回附件引用。 */
  admitAttachment(data, name) {
    return this.attachments.admit(data, name);
  }

  /** 给界面画图用的 data URL。 */
  attachmentUrl(id) {
    return this.attachments.dataUrl(id);
  }

  buildMessages() {
    const records = this.records();
    const messages = [];
    const model = this.resolution && this.resolution.profile ? this.resolution.profile.model : undefined;
    for (const record of records) {
      const data = record.data || {};
      if (record.type === "message/context") {
        messages.push({ role: "user", content: data.text });
      } else if (record.type === "message/user") {
        const content =
          data.steer === true ? `<softlet:interjection>\n${data.text}\n</softlet:interjection>` : data.text;
        messages.push({ role: "user", ...this.userContentOf(content, data.images) });
      } else if (record.type === "message/notice") {
        // silent 只给读者看：热替换交接在工具边界续跑，不需要多一条 user 通知进模型。
        if (data.silent === true) continue;
        messages.push({ role: "user", content: data.text.includes("<softlet:") ? data.text : `（运行时通知）${data.text}` });
      } else if (record.type === "message/assistant") {
        // 历史思考回传：同模型产生的 reasoning 随消息带走，跨模型的丢弃（别的模型的 CoT 不可复用）。
        const reasoning = typeof data.reasoning === "string" ? data.reasoning : "";
        const recorded = typeof data.model === "string" ? data.model : "";
        const foreign =
          reasoning !== "" && typeof model === "string" && model !== "" && recorded !== "" && recorded !== model;
        messages.push({
          role: "assistant",
          content: data.text || "",
          ...(reasoning !== "" && !foreign ? { reasoning } : {}),
          ...(Array.isArray(data.toolCalls) && data.toolCalls.length > 0 ? { toolCalls: data.toolCalls } : {})
        });
      } else if (record.type === "message/tool") {
        messages.push({
          role: "tool",
          toolCallId: data.toolCallId,
          content: data.text || ""
        });
      }
    }
    return messages;
  }

  /** 第一个回合给会话命名：写一条 session/title；之后不改。 */
  ensureSessionTitle(text) {
    const records = this.records();
    if (records.some((record) => record.type === "session/title")) return undefined;
    const title = sessionTitle(text);
    if (title === "") return undefined;
    this.sessions.append(this.sessionId, "session/title", { title });
    return title;
  }

  // ---------- 回合 ----------

  async sendUser(text, images) {
    const value = typeof text === "string" ? text : "";
    const refs = Array.isArray(images) ? images : [];
    if (value.trim() === "" && refs.length === 0) return { ok: false, error: "消息不能为空" };
    if (this.running) return { ok: false, error: "当前回合正在运行" };
    void this.runTurn({ user: true, text: value, imageRefs: refs });
    return { ok: true };
  }

  stop() {
    if (!this.running || !this.abortController) return false;
    this.abortController.abort();
    return true;
  }

  /** 回合进行中补充一句：写进日志，排在模型下一次请求前送达（包成 interjection 块）。 */
  steer(text, images) {
    if (!this.running) return { ok: false, error: "没有运行中的回合" };
    const value = typeof text === "string" ? text : "";
    const refs = Array.isArray(images) ? images : [];
    if (value.trim() === "" && refs.length === 0) return { ok: false, error: "消息不能为空" };
    const record = this.sessions.append(this.sessionId, "message/user", {
      text: value,
      steer: true,
      ...(refs.length === 0 ? {} : { images: refs })
    });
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
    if (boundary.record.data.status !== "interrupted") return false;
    const reason = boundary.record.data.reason;
    if (reason !== "user" && reason !== "error") return false;
    const turnId = boundary.record.data.turnId;
    this.appendUnmatchedToolResults(records, turnId, "结果未知：回合被中断（用户停止/出错）");
    this.appendNotice("继续上一回合。");
    this.sessions.append(this.sessionId, "turn/resume", { turnId, mode: "manual", reason });
    void this.runTurn({ resume: true, turnId, reason });
    return true;
  }

  async runTurn(options = {}) {
    if (this.running || this.disposed) return;
    this.running = true;
    this.abortController = new AbortController();
    this.live = { text: "", reasoning: "", toolCalls: [], activeTool: null };
    const runId = `run-${Date.now()}`;
    let draftId = 0;
    let draftText = "";
    let draftThinking = "";
    let lastFlush = 0;
    /** 把这一段流出来的增量写进 assistant/partial，最多每 400ms 一次。 */
    const flushDraft = (force = false) => {
      if (!force && Date.now() - lastFlush < 400) return;
      if (draftText === "" && draftThinking === "") return;
      lastFlush = Date.now();
      this.sessions.append(this.sessionId, "assistant/partial", {
        runId,
        draftId: `${runId}:${draftId}`,
        text: draftText,
        thinking: draftThinking
      });
      draftText = "";
      draftThinking = "";
    };
    let turnId = options.turnId;
    if (!turnId) {
      turnId = randomId("turn");
      const text = typeof options.text === "string" ? options.text : "";
      const imageFields = Array.isArray(options.imageRefs) && options.imageRefs.length > 0 ? { images: options.imageRefs } : {};
      this.sessions.append(this.sessionId, "turn/start", { turnId, text, ...imageFields });
      const userRecord = this.sessions.append(this.sessionId, "message/user", { text, ...imageFields });
      this.sessions.append(this.sessionId, "turn/user", { text, ...imageFields });
      this.ensureSessionTitle(text);
      this.emit({ type: "record", record: userRecord });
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
        this.sessions.append(this.sessionId, "turn/request", { turnId, seqs: steerSeqs });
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
            if (delta.type === "text") {
              draftText += delta.text;
              if (this.live) this.live.text += delta.text;
            } else {
              draftThinking += delta.text;
              if (this.live) this.live.reasoning += delta.text;
            }
            flushDraft();
            this.emit({ type: "delta", delta });
          }
        });
        flushDraft(true);

        const assistant = this.sessions.append(this.sessionId, "message/assistant", {
          text: result.text,
          ...(result.reasoning === "" ? {} : { reasoning: result.reasoning }),
          ...(result.toolCalls.length > 0 ? { toolCalls: result.toolCalls } : {}),
          model: profile.model,
          draftId: `${runId}:${draftId}`
        });
        draftId += 1;
        this.emit({ type: "record", record: assistant });
        if (result.usage) {
          const usage = {
            input: result.usage.inputTokens ?? 0,
            output: result.usage.outputTokens ?? 0,
            total: result.usage.totalTokens ?? 0,
            ...(result.usage.cacheReadTokens === undefined ? {} : { cacheRead: result.usage.cacheReadTokens }),
            ...(result.usage.reasoningTokens === undefined ? {} : { reasoning: result.usage.reasoningTokens }),
            model: profile.model
          };
          this.sessions.append(this.sessionId, "usage", usage);
        }
        this.live = { text: "", reasoning: "", toolCalls: result.toolCalls, activeTool: null };

        if (result.toolCalls.length === 0) {
          if (typeof result.text === "string" && result.text !== "") {
            this.sessions.append(this.sessionId, "turn/assistant", { text: result.text });
          }
          this.sessions.append(this.sessionId, "turn/end", { turnId, status: "done" });
          this.pendingSteer = [];
          this.running = false;
          this.emit({ type: "turn", running: false });
          return;
        }

        let handoff = false;
        for (const call of result.toolCalls) {
          if (this.disposed) break;
          this.emit({ type: "tool", call, phase: "running" });
          this.sessions.append(this.sessionId, "tool/call", {
            name: call.name,
            arguments: call.arguments || {},
            toolCallId: call.id
          });
          let output;
          const tool = this.tools.byName.get(call.name);
          if (!tool) {
            output = { text: `未知工具：${call.name}`, isError: true };
          } else {
            try {
              const raw = await tool.run(call.arguments || {}, { signal, turnId, sessionId: this.sessionId });
              output =
                typeof raw === "string"
                  ? { text: raw, isError: false }
                  : { text: raw.text ?? "", isError: raw.isError === true, handoff: raw.handoff === true };
            } catch (error) {
              output = { text: errorMessageOf(error), isError: true };
            }
          }
          this.sessions.append(this.sessionId, "tool/result", {
            name: call.name,
            ok: output.isError !== true,
            preview: output.text,
            toolCallId: call.id
          });
          const toolRecord = this.sessions.append(this.sessionId, "message/tool", {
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
          this.sessions.append(this.sessionId, "turn/end", { turnId, status: "interrupted", reason: "reload" });
          this.pendingSteer = [];
          this.running = false;
          this.emit({ type: "turn", running: false });
          try {
            await this.host.swap();
            return; // 旧实例到此为止
          } catch (error) {
            this.running = true;
            this.appendNotice(`热替换失败：${errorMessageOf(error)}；继续用旧代码运行。`);
            this.sessions.append(this.sessionId, "turn/resume", { turnId, mode: "auto", reason: "apply-failed" });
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
        this.sessions.append(this.sessionId, "turn/end", { turnId, status: "interrupted", reason: "user" });
      } else {
        const message = errorMessageOf(error);
        this.log("turn error", message);
        this.appendNotice(`本轮失败：${message}`);
        this.sessions.append(this.sessionId, "turn/end", { turnId, status: "interrupted", reason: "error" });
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
    this.sessions.append(id, "session/prompt", { text: this.systemPrompt });
    this.ensureContext();
    this.emit({ type: "reset" });
    return true;
  }

  selectSession(id) {
    if (this.running) return false;
    if (!isSessionId(id) || !this.sessions.exists(id)) return false;
    this.sessionId = id;
    this.sessions.setCurrent(id);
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
        this.sessions.setCurrent(this.sessionId);
      } else {
        this.sessionId = this.sessions.create();
        this.sessions.append(this.sessionId, "session/prompt", { text: this.systemPrompt });
      }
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
    this.attachments.clear();
    this.sessionId = this.sessions.create();
    this.sessions.append(this.sessionId, "session/prompt", { text: this.systemPrompt });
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
      try {
        this.abortController.abort();
      } catch {
        /* ignore */
      }
      // 不写 turn/end：未闭合回合留给下次启动按 crash 或 reload 续跑。
    }
  }

  viewModel() {
    const records = this.records();
    const sessions = this.sessions.list();
    const boundary = lastTurnBoundary(records);
    const canContinue =
      !this.running &&
      boundary !== null &&
      boundary.type === "ended" &&
      boundary.record.data.status === "interrupted" &&
      (boundary.record.data.reason === "user" || boundary.record.data.reason === "error");
    const delivered = new Set();
    for (const record of records) {
      if (record.type === "turn/request" && Array.isArray(record.data.seqs)) {
        for (const seq of record.data.seqs) delivered.add(seq);
      }
    }
    const pendingSteerSeqs = records
      .filter((record) => record.type === "message/user" && record.data.steer === true && !delivered.has(record.seq))
      .map((record) => record.seq);
    let lastUsage;
    for (const record of records) {
      if (record.type !== "usage") continue;
      lastUsage = {
        inputTokens: record.data.input ?? 0,
        outputTokens: record.data.output ?? 0,
        totalTokens: record.data.total ?? 0,
        ...(record.data.cacheRead === undefined ? {} : { cacheReadTokens: record.data.cacheRead })
      };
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
      contextWindow: this.resolution.profile.contextWindow,
      vision: this.visionEnabled()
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
    if (record.type === "turn/end") return { type: "ended", record };
    if (record.type === "turn/start" || record.type === "turn/resume") return { type: "open", record };
    if (record.type === "turn/interrupt") {
      return { type: "ended", record: { ...record, data: { ...record.data, reason: "crash" } } };
    }
  }
  return null;
}

/** 一个块的 names 集合变了什么（新增 / 移除）；集合缺席或没变时 undefined。 */
function nameChange(previous, current) {
  if (!Array.isArray(previous) || !Array.isArray(current)) return undefined;
  const before = new Set(previous);
  const after = new Set(current);
  const added = current.filter((name) => !before.has(name));
  const removed = previous.filter((name) => !after.has(name));
  if (added.length === 0 && removed.length === 0) return undefined;
  return { added, removed };
}

/** 更新块正文开头的几行：工具目录里出现了什么、消失了什么。 */
function summaryOf(change) {
  if (change === undefined) return "";
  const lines = [];
  if (change.added.length > 0) lines.push(`- 新增：${change.added.join("、")}`);
  if (change.removed.length > 0) lines.push(`- 移除：${change.removed.join("、")}（不要再调用它）`);
  return lines.join("\n");
}

module.exports = { Cell };
