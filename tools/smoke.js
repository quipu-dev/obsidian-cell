#!/usr/bin/env node
/**
 * 离线冒烟：不需要 Obsidian、不需要真实模型（本地 stub 模型服务器）。
 *
 *   node tools/smoke.js
 *
 * 在临时目录里拷一份 cell，用 stub /chat/completions 跑：真实回合 + 工具调用、
 * 回合中插话（steer）、崩溃续跑（未闭合回合）、用户停止后的手动继续。
 * 结束后删掉临时目录；失败时退出码 1。
 */
const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");

const CELL_ROOT = path.resolve(__dirname, "..");
const TMP_ROOT = path.join(CELL_ROOT, ".tmp", `smoke-${process.pid}`);

function copyClosure(from, to) {
  const skip = new Set([".git", "node_modules", "data", ".softlet", "dist", ".tmp", "tmp", "config.json"]);
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.has(entry.name) || entry.name.endsWith(".log")) continue;
    fs.cpSync(path.join(from, entry.name), path.join(to, entry.name), { recursive: true });
  }
}

function waitFor(predicate, timeoutMs = 8000, label = "condition") {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let ok = false;
      try {
        ok = predicate();
      } catch {
        ok = false;
      }
      if (ok) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error(`等待超时：${label}`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

// ---------- stub 模型服务器 ----------

function startStubServer() {
  const state = { handler: null, requests: [] };

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url.includes("/chat/completions")) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      state.requests.push(body);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
      const finish = (usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }) => {
        send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
        res.write("data: [DONE]\n\n");
        res.end();
      };
      const replyText = (text, usage) => {
        send({ choices: [{ index: 0, delta: { content: text } }] });
        finish(usage);
      };
      const replyToolCall = (id, name, args) => {
        send({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }]
            }
          }]
        });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
        res.write("data: [DONE]\n\n");
        res.end();
      };
      const handler = state.handler;
      if (!handler) {
        replyText("（stub 没有 handler）");
        return;
      }
      try {
        handler({ body, send, finish, replyText, replyToolCall, res });
      } catch (error) {
        replyText(`stub error: ${String(error && error.message || error)}`);
      }
    });
  });

  return {
    state,
    listen: () =>
      new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => resolve(server.address().port));
      }),
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role === "user" && typeof message.content === "string") return message.content;
  }
  return "";
}

function lastRole(messages) {
  const last = messages[messages.length - 1];
  return last ? last.role : "";
}

function allText(messages) {
  return messages.map((message) => (typeof message.content === "string" ? message.content : "")).join("\n");
}

async function main() {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const cellDir = path.join(TMP_ROOT, "cell");
  const dataDir = path.join(TMP_ROOT, "data");
  const configDir = path.join(TMP_ROOT, "config");
  copyClosure(CELL_ROOT, cellDir);
  fs.mkdirSync(configDir, { recursive: true });

  const stub = startStubServer();
  const port = await stub.listen();

  fs.writeFileSync(
    path.join(configDir, "models.json"),
    `${JSON.stringify({
      version: 1,
      providers: {
        stub: {
          name: "Stub",
          baseURL: `http://127.0.0.1:${port}`,
          apiKeyEnv: "SMOKE_API_KEY",
          models: [{ id: "stub-model", name: "Stub Model", reasoning: false }]
        }
      }
    }, null, 2)}\n`
  );
  fs.writeFileSync(
    path.join(configDir, "settings.json"),
    `${JSON.stringify({ defaultProvider: "stub", defaultModel: "stub-model", defaultThinkingLevel: "off" }, null, 2)}\n`
  );
  fs.writeFileSync(path.join(configDir, "credentials.env"), "SMOKE_API_KEY=smoke-test-key\n");
  fs.writeFileSync(path.join(configDir, "AGENTS.md"), "# 机器级约定\n\n- 机器级规则。\n");
  process.env.SOFTLET_CONFIG_HOME = configDir;
  process.env.SOFTLET_CREDENTIALS = path.join(configDir, "credentials.env");

  const { Cell } = require(path.join(cellDir, "src", "host", "cell.js"));
  const { JobService } = require(path.join(cellDir, "src", "host", "jobs.js"));
  const jobs = new JobService({ dir: path.join(dataDir, "jobs") });
  const host = {
    prepareApply: async () => ({ ok: true, unchanged: true, tools: [] }),
    swap: async () => true
  };
  const options = {
    obsidian: {},
    app: {},
    plugin: {},
    cellDir,
    vaultDir: TMP_ROOT,
    dataDir,
    jobs,
    host,
    log: () => {}
  };

  const checks = [];
  const check = (name, fn) => {
    fn();
    checks.push(name);
  };

  // ---- 1. 真实回合 + 工具调用 ----
  let cell = new Cell(options);
  await cell.ready;
  stub.state.handler = ({ body, replyText, replyToolCall }) => {
    const messages = body.messages || [];
    if (lastRole(messages) === "tool") {
      replyText("完成：已读取文件");
    } else {
      replyToolCall("call_read_1", "read", { path: "README.md" });
    }
  };
  await cell.sendUser("读一下 README");
  await waitFor(() => !cell.running && cell.records().some((r) => r.type === "turn/end" && r.data.status === "done"), 8000, "turn1 done");
  {
    const records = cell.records();
    const tool = records.find((r) => r.type === "message/tool");
    check("回合运行并调用 read 工具", () => {
      assert(tool && tool.data.name === "read", "应当有 read 工具记录");
      assert(String(tool.data.text).includes("[README.md 行 1-"), "read 输出应包含 README 内容");
      assert.strictEqual(records.filter((r) => r.type === "message/assistant").pop().data.text, "完成：已读取文件");
      assert(records.some((r) => r.type === "turn/request" && Array.isArray(r.data.seqs) && r.data.seqs.length === 0));
      const call = records.find((r) => r.type === "tool/call");
      const result = records.find((r) => r.type === "tool/result");
      assert(call && call.data.name === "read" && call.data.toolCallId === "call_read_1", "应当有 tool/call 记录");
      assert(result && result.data.ok === true && result.data.toolCallId === "call_read_1", "应当有 tool/result 记录");
      assert(records.some((r) => r.type === "usage" && r.data.total === 15), "应当有 usage 记录");
      assert(records.some((r) => r.type === "session/title"), "第一个回合应当写入会话标题");
    });
  }
  {
    const records = cell.records();
    const blocks = records.filter((r) => r.type === "message/context");
    check("上下文块：系统提示词冻结、三块带最新声明与标签、工具目录记 names", () => {
      assert(
        records.some((r) => r.type === "session/prompt" && r.data.text.includes("<context_blocks>") && r.data.text.includes("<rules>")),
        "session/prompt 应冻结系统提示词"
      );
      const byName = new Map(blocks.map((r) => [r.data.block, r]));
      assert.deepStrictEqual([...byName.keys()].sort(), ["cell_identity", "project_instructions", "tool_catalog"]);
      for (const block of blocks) {
        assert(block.data.mode === "load" && /^[0-9a-f]{64}$/.test(block.data.digest), `${block.data.block} 应有 load 与摘要`);
        assert(
          block.data.text.startsWith(`<softlet:${block.data.block}>\n以下是本会话的最新一份；`),
          `${block.data.block} 正文应以最新声明开头`
        );
      }
      const project = byName.get("project_instructions").data.text;
      assert(project.includes('<softlet:machine path="') && project.includes("</softlet:machine>"), "机器级约定应包在 <softlet:machine> 里");
      assert(project.includes('<softlet:cell path="') && project.includes("</softlet:cell>"), "本细胞约定应包在 <softlet:cell> 里");
      const tools = byName.get("tool_catalog").data;
      assert(tools.text.includes("工具由接口提供，调用方式见每个工具自己的描述。"), "工具目录应有固定开头");
      assert(tools.text.includes("- read：") && tools.text.includes("怎么用："), "工具目录应列出工具与使用规矩");
      assert(Array.isArray(tools.names) && tools.names.includes("read") && tools.names.includes("apply"), "工具目录应记下 names 集合");
      assert(!tools.names.includes("ls"), "ls 工具应已去掉");
    });
  }
  {
    const sessionFile = path.join(dataDir, "sessions", cell.sessionId, "session.jsonl");
    const lines = fs.readFileSync(sessionFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const pointer = fs.readFileSync(path.join(dataDir, "sessions", "current"), "utf8").trim();
    check("会话文件是 node 宿主格式：header + {type,seq,time,data}", () => {
      assert.strictEqual(lines[0].type, "session");
      assert.strictEqual(lines[0].format, "01M9G0FKZQBHMSQ8QB0W9TFJ1C");
      assert.strictEqual(lines[0].id, cell.sessionId);
      assert.strictEqual(pointer, cell.sessionId);
      assert(
        lines.slice(1).every((r) => typeof r.type === "string" && typeof r.seq === "number" && typeof r.time === "number" && r.data && typeof r.data === "object"),
        "每条记录都应当是 {type, seq, time, data}"
      );
    });
  }

  // ---- 2. 回合中插话（steer） ----
  cell.newSession();
  stub.state.handler = ({ body, replyText, replyToolCall }) => {
    const messages = body.messages || [];
    if (lastRole(messages) === "tool") {
      const sawInterjection = allText(messages).includes("<softlet:interjection>");
      replyText(sawInterjection ? "收到插话" : "没看到插话");
    } else {
      // 故意延迟，让插话在请求进行中到达
      setTimeout(() => {
        try {
          replyToolCall("call_shell_1", "shell", { command: "echo hi" });
        } catch {
          // 请求可能已结束
        }
      }, 200);
    }
  };
  await cell.sendUser("插话测试");
  await new Promise((resolve) => setTimeout(resolve, 60));
  const steerResult = cell.steer("插一句");
  assert(steerResult.ok, "运行中应当能插话");
  await waitFor(() => !cell.running && cell.records().some((r) => r.type === "turn/end" && r.data.status === "done"), 8000, "turn2 done");
  {
    const records = cell.records();
    const request = records.filter((r) => r.type === "turn/request").pop();
    const steerRecord = records.find((r) => r.type === "message/user" && r.data.steer === true);
    check("回合中插话在下一请求送达", () => {
      assert(steerRecord, "应当有 steer 标记的用户记录");
      assert(request && Array.isArray(request.data.seqs) && request.data.seqs.includes(steerRecord.seq), "turn/request.data.seqs 应带上插话 seq");
      assert.strictEqual(records.filter((r) => r.type === "message/assistant").pop().data.text, "收到插话");
    });
  }

  // ---- 2b. 图片附件：准入 → 记录引用 → 请求里是 image_url part ----
  cell.newSession();
  {
    const zlib = require("zlib");
    const crc32 = (buf) => {
      let c;
      let crc = 0xffffffff;
      for (let n = 0; n < buf.length; n += 1) {
        c = (crc ^ buf[n]) & 0xff;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crc = (crc >>> 8) ^ c;
      }
      return (crc ^ 0xffffffff) >>> 0;
    };
    const png = (w, h) => {
      const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8;
      ihdr[9] = 2;
      const idat = zlib.deflateSync(Buffer.alloc((w * 3 + 1) * h, 0));
      const chunks = [];
      const chunk = (t, d) => {
        const l = Buffer.alloc(4);
        l.writeUInt32BE(d.length);
        const td = Buffer.concat([Buffer.from(t), d]);
        const c = Buffer.alloc(4);
        c.writeUInt32BE(crc32(td));
        chunks.push(l, td, c);
      };
      chunk("IHDR", ihdr);
      chunk("IDAT", idat);
      chunk("IEND", Buffer.alloc(0));
      return Buffer.concat([sig, ...chunks]);
    };
    const ref = cell.admitAttachment(png(2, 2), "shot.png");
    assert(ref && /^sha256:/.test(ref.id), "准入应返回内容寻址引用");
    assert(cell.attachmentUrl(ref.id).startsWith("data:image/png;base64,"), "应按引用读回图片");
    stub.state.handler = ({ body, replyText }) => {
      const messages = body.messages || [];
      const last = messages[messages.length - 1] || {};
      const hasImage =
        Array.isArray(last.content) &&
        last.content.some(
          (part) =>
            part.type === "image_url" &&
            String((part.image_url && part.image_url.url) || "").startsWith("data:image/png;base64,")
        );
      replyText(hasImage ? "看到图片" : "没有图片");
    };
    await cell.sendUser("看图", [ref]);
    await waitFor(() => !cell.running && cell.records().some((r) => r.type === "turn/end" && r.data.status === "done"), 8000, "image turn done");
    const records = cell.records();
    check("图片附件：准入、落盘引用、请求带 image_url", () => {
      const user = records.find((r) => r.type === "message/user" && Array.isArray(r.data.images));
      assert(user && user.data.images[0].id === ref.id, "用户记录应带图片引用");
      assert.strictEqual(records.filter((r) => r.type === "message/assistant").pop().data.text, "看到图片");
    });
  }

  // ---- 2b3. 历史思考记录随请求回传（reasoning_content） ----
  cell.newSession();
  {
    let sawReasoning = false;
    stub.state.handler = ({ body, send, replyText, res }) => {
      const messages = body.messages || [];
      if (lastRole(messages) === "tool") {
        const assistant = messages.filter((message) => message.role === "assistant").pop() || {};
        sawReasoning = assistant.reasoning_content === "上一轮思考";
        replyText(sawReasoning ? "看到思考" : "没看到思考");
        return;
      }
      // 第一趟：先流一段思考，再发工具调用；同一回合的第二趟请求要把它带回。
      send({ choices: [{ index: 0, delta: { reasoning_content: "上一轮思考" } }] });
      send({
        choices: [{
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: "call_reason_1", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "README.md" }) } }]
          }
        }]
      });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
      res.write("data: [DONE]\n\n");
      res.end();
    };
    await cell.sendUser("思考回传测试");
    await waitFor(() => !cell.running && cell.records().some((r) => r.type === "turn/end" && r.data.status === "done"), 8000, "reasoning turn done");
    let sawAcrossTurn = false;
    stub.state.handler = ({ body, replyText }) => {
      const messages = body.messages || [];
      sawAcrossTurn = messages.some((message) => message.role === "assistant" && message.reasoning_content === "上一轮思考");
      replyText(sawAcrossTurn ? "跨回合也看到思考" : "跨回合没看到思考");
    };
    await cell.sendUser("再问一句");
    await waitFor(
      () => !cell.running && cell.records().filter((r) => r.type === "turn/end" && r.data.status === "done").length >= 2,
      8000,
      "reasoning turn 2 done"
    );
    const records = cell.records();
    check("历史思考记录作为 reasoning_content 回传", () => {
      assert(records.some((r) => r.type === "message/assistant" && r.data.reasoning === "上一轮思考"), "日志应保存 reasoning");
      assert(sawReasoning, "同一回合的工具循环请求应带回 reasoning_content");
      assert(sawAcrossTurn, "下一回合的请求应带回历史 reasoning_content");
      assert.strictEqual(records.filter((r) => r.type === "message/assistant").pop().data.text, "跨回合也看到思考");
    });
  }
  {
    const { wireMessages } = require(path.join(cellDir, "src", "host", "model.js"));
    const history = [
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1", reasoning: "r1" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "a2", reasoning: "r2" }
    ];
    check("reasoning_content 的模型规则：V4 每条都带，旧系只带最后一条 user 之后", () => {
      const v4 = wireMessages("SYS", history, "deepseek-v4.1-flash").filter((m) => m.role === "assistant");
      assert.strictEqual(v4[0].reasoning_content, "r1");
      assert.strictEqual(v4[1].reasoning_content, "r2");
      const empty = wireMessages("SYS", [{ role: "user", content: "u1" }, { role: "assistant", content: "a1" }], "deepseek-v4-pro");
      assert.strictEqual(empty.filter((m) => m.role === "assistant")[0].reasoning_content, "");
      const legacy = wireMessages("SYS", history, "deepseek-chat").filter((m) => m.role === "assistant");
      assert.strictEqual(legacy[0].reasoning_content, undefined);
      assert.strictEqual(legacy[1].reasoning_content, "r2");
    });
  }
  cell.newSession();
  {
    cell.sessions.append(cell.sessionId, "message/assistant", { text: "旧回答", reasoning: "别的模型的思考", model: "other-model" });
    const messages = cell.buildMessages();
    check("跨模型 reasoning 不回传", () => {
      const assistant = messages.find((m) => m.role === "assistant");
      assert(assistant && assistant.reasoning === undefined, "别的模型产生的 reasoning 应丢弃");
    });
  }

  // ---- 2c. 后台任务结束：message/context 的 event（不是 notice） ----
  {
    const target = cell.sessionId;
    jobs.start("printf smoke-job", { label: "smoke-job", sessionId: target });
    await waitFor(
      () => cell.records().some((r) => r.type === "message/context" && r.data.block === "job"),
      8000,
      "job event"
    );
    const records = cell.records();
    const event = records.filter((r) => r.type === "message/context" && r.data.block === "job").pop();
    check("后台任务结束写 message/context 事件", () => {
      assert(event && event.data.mode === "event", "应为 mode=event 的 message/context");
      assert(String(event.data.text).includes('<softlet:event kind="job">'), "正文应带 <softlet:event kind=\"job\">");
      assert(!records.some((r) => r.type === "message/notice" && String(r.data.text).includes("smoke-job")), "不应再写 notice");
    });
  }

  // ---- 2d. 工具目录块更新：替换时带 change 摘要与 names ----
  cell.newSession();
  {
    cell.tools.prompts.push({ name: "browser-probe", snippet: "探测", guidelines: ["别乱用"] });
    cell.ensureContext();
    const update = cell
      .records()
      .filter((r) => r.type === "message/context" && r.data.block === "tool_catalog")
      .pop();
    check("上下文块更新：替换文本与 change 摘要", () => {
      assert(update && update.data.mode === "update", "应追加一条 update 记录");
      assert.deepStrictEqual(update.data.change, { added: ["browser-probe"], removed: [] });
      assert(String(update.data.text).includes('<softlet:update kind="tool_catalog">'), "应包在 <softlet:update> 里");
      assert(String(update.data.text).includes("- 新增：browser-probe"), "正文开头应写新增");
      assert(Array.isArray(update.data.names) && update.data.names.includes("browser-probe"), "记录应带新 names");
    });
    cell.tools.prompts.pop();
  }

  // ---- 3. 崩溃续跑：未闭合回合 ----
  cell.newSession();
  const crashSession = cell.sessionId;
  cell.sessions.append(crashSession, "session/prompt", { text: cell.systemPrompt });
  cell.sessions.append(crashSession, "message/user", { text: "续跑测试" });
  cell.sessions.append(crashSession, "turn/start", { turnId: "turn_crash_1" });
  cell.sessions.append(crashSession, "turn/request", { turnId: "turn_crash_1", seqs: [] });
  cell.sessions.append(crashSession, "message/assistant", {
    turnId: "turn_crash_1",
    text: "",
    toolCalls: [{ id: "call_fake_1", name: "read", arguments: { path: "README.md" } }],
    model: "stub-model"
  });
  cell.dispose("unload");
  let resumedSeen = false;
  stub.state.handler = ({ body, replyText }) => {
    const messages = body.messages || [];
    if (allText(messages).includes("结果未知")) {
      resumedSeen = true;
      replyText("续跑完成");
    } else {
      replyText("不应走到这里");
    }
  };
  const cell2 = new Cell(options);
  await cell2.ready;
  await waitFor(() => !cell2.running && cell2.records().some((r) => r.type === "turn/end" && r.data.status === "done" && r.data.turnId === "turn_crash_1"), 8000, "resume done");
  {
    const records = cell2.records();
    check("崩溃留下的未闭合回合被标记并续跑", () => {
      assert(resumedSeen, "续跑请求应带「结果未知」工具结果");
      assert(records.some((r) => r.type === "turn/interrupt" && r.data.reason === "crash"));
      assert(records.some((r) => r.type === "turn/resume" && r.data.mode === "auto"));
      assert(records.some((r) => r.type === "tool/result" && r.data.toolCallId === "call_fake_1" && r.data.ok === false), "未配对调用应补一条失败的工具结果");
      assert.strictEqual(records.filter((r) => r.type === "message/assistant").pop().data.text, "续跑完成");
    });
  }

  // ---- 4. 用户停止 → 手动继续 ----
  cell2.newSession();
  let stopPhase = 0;
  stub.state.handler = ({ replyText, res }) => {
    stopPhase += 1;
    if (stopPhase === 1) {
      // 保持请求挂起，直到被 abort
      res.on("close", () => {});
    } else {
      replyText("继续完成");
    }
  };
  await cell2.sendUser("停止测试");
  await waitFor(() => cell2.running, 2000, "turn4 running");
  await new Promise((resolve) => setTimeout(resolve, 80));
  cell2.stop();
  await waitFor(() => !cell2.running, 4000, "turn4 stopped");
  {
    const vm1 = cell2.viewModel();
    check("停止后可标记为可继续", () => {
      assert.strictEqual(vm1.canContinue, true, "停止后 canContinue 应为 true");
      const end = cell2.records().filter((r) => r.type === "turn/end").pop();
      assert(end && end.data.reason === "user");
    });
  }
  assert(cell2.continueTurn(), "continueTurn 应成功");
  await waitFor(() => !cell2.running && cell2.records().some((r) => r.type === "turn/end" && r.data.status === "done" && r.data.reason === undefined), 8000, "continue done");
  {
    const records = cell2.records();
    check("手动继续续跑同一回合", () => {
      assert(records.some((r) => r.type === "turn/resume" && r.data.mode === "manual" && r.data.reason === "user"));
      assert.strictEqual(records.filter((r) => r.type === "message/assistant").pop().data.text, "继续完成");
    });
  }

  cell2.dispose("smoke");

  // ---- 5. 热替换续跑的 notice 只给读者（silent），不进模型 ----
  {
    const seed = new Cell(options);
    await seed.ready;
    seed.newSession();
    const reloadSession = seed.sessionId;
    seed.sessions.append(reloadSession, "session/prompt", { text: seed.systemPrompt });
    seed.sessions.append(reloadSession, "message/user", { text: "热替换续跑测试" });
    seed.sessions.append(reloadSession, "turn/start", { turnId: "turn_reload_1" });
    seed.sessions.append(reloadSession, "turn/request", { turnId: "turn_reload_1", seqs: [] });
    seed.sessions.append(reloadSession, "message/assistant", { text: "", toolCalls: [], model: "stub-model" });
    seed.sessions.append(reloadSession, "turn/end", { turnId: "turn_reload_1", status: "interrupted", reason: "reload" });
    seed.dispose("reload");

    let sawNotice = false;
    stub.state.handler = ({ body, replyText }) => {
      if (allText(body.messages || []).includes("上一回合因")) sawNotice = true;
      replyText("热替换续跑完成");
    };
    const cell3 = new Cell(options);
    await cell3.ready;
    await waitFor(
      () => !cell3.running && cell3.records().some((r) => r.type === "turn/end" && r.data.status === "done" && r.data.turnId === "turn_reload_1"),
      8000,
      "reload resume done"
    );
    {
      const records = cell3.records();
      const notice = records.find((r) => r.type === "message/notice" && r.data.silent === true);
      check("热替换续跑的 notice 是 silent，不进模型上下文", () => {
        assert(!sawNotice, "模型请求里不应出现续跑通知");
        assert(notice && String(notice.data.text).includes("热替换"), "应有 silent 的热替换消息");
        assert(records.some((r) => r.type === "turn/resume" && r.data.reason === "reload"), "应自动续跑");
      });
    }
    cell3.dispose("smoke");
  }
  await stub.close();
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  console.log(`smoke ok：${checks.length} 项检查通过`);
  for (const name of checks) console.log(`  ✓ ${name}`);
}

main().catch((error) => {
  console.error(`smoke 失败：${String((error && error.stack) || error)}`);
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {
    // ignore
  }
  process.exit(1);
});
