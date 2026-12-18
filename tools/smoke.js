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
      replyText("完成：已列出目录");
    } else {
      replyToolCall("call_ls_1", "ls", {});
    }
  };
  await cell.sendUser("列目录");
  await waitFor(() => !cell.running && cell.records().some((r) => r.type === "turn/end" && r.data.status === "done"), 8000, "turn1 done");
  {
    const records = cell.records();
    const tool = records.find((r) => r.type === "message/tool");
    check("回合运行并调用 ls 工具", () => {
      assert(tool && tool.data.name === "ls", "应当有 ls 工具记录");
      assert(String(tool.data.text).includes("src/"), "ls 输出应包含 src/");
      assert.strictEqual(records.filter((r) => r.type === "message/assistant").pop().data.text, "完成：已列出目录");
      assert(records.some((r) => r.type === "turn/request" && Array.isArray(r.data.seqs) && r.data.seqs.length === 0));
      const call = records.find((r) => r.type === "tool/call");
      const result = records.find((r) => r.type === "tool/result");
      assert(call && call.data.name === "ls" && call.data.toolCallId === "call_ls_1", "应当有 tool/call 记录");
      assert(result && result.data.ok === true && result.data.toolCallId === "call_ls_1", "应当有 tool/result 记录");
      assert(records.some((r) => r.type === "usage" && r.data.total === 15), "应当有 usage 记录");
      assert(records.some((r) => r.type === "session/title"), "第一个回合应当写入会话标题");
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
    toolCalls: [{ id: "call_fake_1", name: "ls", arguments: {} }],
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
