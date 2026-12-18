#!/usr/bin/env node
/**
 * 外壳纯函数与转录渲染的离线测试（无 Obsidian、无浏览器）。
 *
 *   node tools/shell-test.js
 *
 * 用一个极简的 DOM stub 驱动 src/shell/transcript.js，验证回合投影、折叠状态、
 * 增量对账、用量与任务辅助函数。失败时退出码 1。
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

// ---------- 极简 DOM stub ----------

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || "div").toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.className = "";
    this._text = "";
    this.dataset = {};
    this.style = {};
    this.attrs = {};
    this.listeners = new Map();
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
  }
  get classList() {
    const self = this;
    return {
      add(cls) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        set.add(cls);
        self.className = [...set].join(" ");
      },
      remove(cls) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        set.delete(cls);
        self.className = [...set].join(" ");
      },
      toggle(cls, force) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        const has = set.has(cls);
        const next = force === undefined ? !has : !!force;
        if (next) set.add(cls);
        else set.delete(cls);
        self.className = [...set].join(" ");
      },
      contains(cls) {
        return self.className.split(/\s+/).includes(cls);
      }
    };
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this._text = String(value ?? "");
    this.children = [];
  }
  get childNodes() {
    return this.children;
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  replaceWith() {}
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener() {}
  dispatch(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  getAttribute(name) {
    return this.attrs[name];
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  closest(selector) {
    const cls = String(selector).replace(/^\./, "");
    if (this.classList.contains(cls)) return this;
    return this.parentNode && this.parentNode.closest ? this.parentNode.closest(selector) : null;
  }
  focus() {}
  select() {}
  click() {
    this.dispatch("click", { stopPropagation() {}, preventDefault() {}, target: this });
  }
  get isConnected() {
    return !!this.parentNode;
  }
}

const sessionStore = new Map();
global.document = {
  createElement: (tag) => new FakeNode(tag),
  addEventListener: () => {},
  removeEventListener: () => {}
};
global.sessionStorage = {
  getItem: (key) => (sessionStore.has(key) ? sessionStore.get(key) : null),
  setItem: (key, value) => sessionStore.set(key, String(value)),
  removeItem: (key) => sessionStore.delete(key)
};
global.navigator = { clipboard: { writeText: () => Promise.resolve() } };
global.window = { innerHeight: 800 };

const turns = require(path.join(ROOT, "src", "shell", "turns.js"));
const usage = require(path.join(ROOT, "src", "shell", "usage.js"));
const jobsMod = require(path.join(ROOT, "src", "shell", "jobs.js"));
const sessionsMod = require(path.join(ROOT, "src", "shell", "sessions.js"));
const { toolViewOf } = require(path.join(ROOT, "src", "shell", "tool-view.js"));
const { createTranscript } = require(path.join(ROOT, "src", "shell", "transcript.js"));

const checks = [];
function check(name, fn) {
  fn();
  checks.push(name);
}

// ---------- 回合投影 ----------

function rec(seq, type, data = {}) {
  return { seq, type, time: Date.UTC(2026, 0, 1, 0, 0, seq), data };
}

const sampleRecords = [
  rec(1, "message/context", { block: "cell_identity", mode: "load", text: "上下文" }),
  rec(2, "message/user", { text: "列目录" }),
  rec(3, "turn/start", { turnId: "t1" }),
  rec(4, "message/assistant", { text: "", reasoning: "想一想", toolCalls: [{ id: "c1", name: "read", arguments: {} }] }),
  rec(5, "tool/result", { toolCallId: "c1", name: "read", ok: true, preview: "src/\nREADME.md" }),
  rec(6, "message/assistant", { text: "目录里有两个条目" }),
  rec(7, "usage", { input: 100, output: 20, total: 120 }),
  rec(8, "turn/end", { turnId: "t1", status: "done" })
];

const allTurns = turns.groupTurns(sampleRecords, false);
const projection = allTurns.filter((turn) => turn.user !== undefined);
check("回合分组：先有装载上下文回合，再是一个用户回合", () => {
  assert.strictEqual(allTurns[0].loadOnly, true, "首条上下文形成 loadOnly 回合");
  assert.strictEqual(projection.length, 1);
  assert.strictEqual(projection[0].user, "列目录");
  assert.strictEqual(projection[0].status, "done");
  assert.strictEqual(projection[0].steps, 1);
  assert.deepStrictEqual(projection[0].tools, ["read"]);
});
check("回合内部顺序：思考、工具、答案", () => {
  const kinds = projection[0].pieces.map((p) => (p.kind === "row" ? `row:${p.row.kind}` : `${p.kind}`));
  assert.deepStrictEqual(kinds, ["row:thinking", "row:tool", "answer"]);
  const tool = projection[0].pieces[1].row;
  assert.strictEqual(tool.ok, true);
  assert.strictEqual(tool.preview, "src/\nREADME.md");
  assert.strictEqual(tool.summary, ".");
});
check("过程块聚合：连续行聚成一块，气泡隔开", () => {
  const groups = turns.groupsOf(projection[0]);
  assert.deepStrictEqual(groups.map((g) => g.kind), ["rows", "answer"]);
  assert.strictEqual(groups[0].rows.length, 2);
});
check("折叠标签：完成 · 时长 · 步数 · 工具", () => {
  const parts = turns.turnLabelEntries(projection[0]).map((p) => p.kind);
  assert.deepStrictEqual(parts, ["state", "duration", "steps", "tools"]);
  const label = turns.turnLabel(projection[0]);
  assert(label.startsWith("已完成"), label);
});

check("上下文装载：session/prompt 投影为最前的系统提示词块（共四块）", () => {
  const records = [
    rec(1, "session/prompt", { text: "元规则" }),
    rec(2, "message/context", { block: "cell_identity", mode: "load", text: "身份" }),
    rec(3, "message/context", { block: "project_instructions", mode: "load", text: "约定" }),
    rec(4, "message/context", { block: "tool_catalog", mode: "load", text: "工具" }),
    rec(5, "message/user", { text: "嗨" })
  ];
  const list = turns.groupTurns(records, false);
  assert.strictEqual(list[0].loadOnly, true, "装载回合仍只装载");
  const rows = list[0].pieces.filter((piece) => piece.kind === "row").map((piece) => piece.row);
  assert.deepStrictEqual(
    rows.map((row) => row.title),
    ["系统提示词", "细胞身份已装载", "项目约定已装载", "工具目录已装载"]
  );
  assert.strictEqual(rows[0].text, "元规则");
  assert.strictEqual(rows[0].mode, "load");
  assert.strictEqual(rows[0].summary, undefined);
});

check("上下文更新与事件：标题与集合变化摘要", () => {
  const records = [
    rec(1, "message/context", { block: "tool_catalog", mode: "update", text: "新目录", change: { added: ["browser"], removed: ["edit"] } }),
    rec(2, "message/context", { block: "job", mode: "event", text: '<softlet:event kind="job">x</softlet:event>' })
  ];
  const list = turns.groupTurns(records, false);
  const rows = list[0].pieces.filter((piece) => piece.kind === "row").map((piece) => piece.row);
  assert.strictEqual(rows[0].title, "工具目录已更新");
  assert.strictEqual(rows[0].summary, "新增 browser · 移除 edit");
  assert.strictEqual(rows[1].title, "后台任务已结束");
  assert.strictEqual(rows[1].summary, undefined);
});

check("转录渲染：装载回合头部写「上下文装载 · 4 块」", () => {
  const wrap = new FakeNode("div");
  const containerEl = new FakeNode("div");
  wrap.appendChild(containerEl);
  const transcript = createTranscript({
    obsidian: { MarkdownRenderer: { render: (app, text, target) => { target.textContent = text; } } },
    app: {},
    component: {},
    containerEl
  });
  const records = [
    rec(1, "session/prompt", { text: "元规则" }),
    rec(2, "message/context", { block: "cell_identity", mode: "load", text: "身份" }),
    rec(3, "message/context", { block: "project_instructions", mode: "load", text: "约定" }),
    rec(4, "message/context", { block: "tool_catalog", mode: "load", text: "工具" })
  ];
  transcript.render({
    env: { name: "test" },
    sessionId: "s4",
    running: false,
    records,
    sessions: [],
    canContinue: false,
    profile: {},
    tools: []
  });
  const process = containerEl.children.find((node) => node.className.includes("sc-process"));
  assert(process, "应渲染出装载回合的过程块");
  const head = process.children[0];
  assert(head.className.includes("sc-turn-head"), `过程块第一个子节点应为头部：${head.className}`);
  assert(head.textContent.includes("上下文装载"), `头部应写上下文装载：${head.textContent}`);
  assert(head.textContent.includes("4 块"), `头部应数到四块：${head.textContent}`);
  transcript.unmount();
});

check("插话：读到的是气泡边界，未读到附在答案之后", () => {
  const records = [
    rec(1, "message/user", { text: "开始" }),
    rec(2, "turn/start", { turnId: "t1" }),
    rec(3, "message/user", { text: "读到这句", steer: true }),
    rec(4, "message/user", { text: "没读到这句", steer: true }),
    rec(5, "turn/request", { turnId: "t1", seqs: [3] }),
    rec(6, "message/assistant", { text: "回答" }),
    rec(7, "turn/end", { turnId: "t1", status: "done" })
  ];
  const list = turns.groupTurns(records, false);
  assert.strictEqual(list.length, 1);
  assert.deepStrictEqual(list[0].unread.map((u) => u.text), ["没读到这句"]);
  const kinds = turns.groupsOf(list[0]).map((g) => g.kind);
  assert.ok(kinds.includes("said"), `读到过的插话应成为气泡：${kinds}`);
});

check("运行中的回合：状态为 running，实时行在", () => {
  const records = [
    rec(1, "message/user", { text: "开始" }),
    rec(2, "turn/start", { turnId: "t1" }),
    rec(3, "message/assistant", { text: "", toolCalls: [{ id: "c1", name: "shell", arguments: { command: "sleep 99" } }] })
  ];
  const list = turns.groupTurns(records, true);
  assert.strictEqual(list[0].status, "running");
  const tool = list[0].pieces[0].row;
  assert.strictEqual(tool.ok, undefined, "没结果的工具调用应仍是运行中");
});
check("崩溃中断：已结束回合里未结算的工具标为失败", () => {
  const records = [
    rec(1, "message/user", { text: "开始" }),
    rec(2, "turn/start", { turnId: "t1" }),
    rec(3, "message/assistant", { text: "", toolCalls: [{ id: "c1", name: "read", arguments: {} }] }),
    rec(4, "turn/interrupt", { turnId: "t1", reason: "crash" })
  ];
  const list = turns.groupTurns(records, false);
  assert.strictEqual(list[0].status, "stopped");
  const tool = list[0].pieces[0].row;
  assert.strictEqual(tool.ok, false);
  assert(String(tool.preview).includes("没有结果"));
});

// ---------- 用量 ----------

check("用量累计与缓存命中", () => {
  const records = [
    rec(1, "usage", { input: 1000, output: 100, total: 1100, cacheRead: 800 }),
    rec(2, "usage", { input: 2000, output: 200, total: 2200, cacheRead: 1500 }),
    rec(3, "usage", { input: 500, output: 50, total: 550 })
  ];
  const totals = usage.usageTotals(records);
  assert.strictEqual(totals.calls, 3);
  assert.strictEqual(totals.total, 3850);
  assert.strictEqual(totals.cachedCalls, 2);
  assert.strictEqual(totals.cacheRead, 2300);
  assert.strictEqual(totals.uncached, 700);
  assert.strictEqual(usage.cacheHitRate(totals), 76.6);
  assert.strictEqual(usage.formatTokens(12000), "12K");
  assert.strictEqual(usage.formatExact(12345), "12 345");
});
check("上下文占用取最新一次请求", () => {
  const records = [rec(1, "usage", { input: 4000, output: 10, total: 4010 })];
  const ctx1 = usage.contextUsage(records, 10000);
  assert.strictEqual(ctx1.percent, 40);
  assert.strictEqual(usage.contextReadout(ctx1), "40%");
  assert.strictEqual(usage.contextReadout(usage.contextUsage(records)), "4K");
});

// ---------- 任务辅助 ----------

check("任务排序与标签派生", () => {
  const now = Date.now();
  const list = [
    { id: "a", status: "exited", startedAt: now - 3000, endedAt: now - 1000, command: "echo a", exitCode: 0 },
    { id: "b", status: "running", startedAt: now - 2000, command: "sleep 9" },
    { id: "c", status: "exited", startedAt: now - 5000, endedAt: now - 500, command: "echo c", exitCode: 1 }
  ];
  const sorted = jobsMod.sortJobs(list);
  assert.deepStrictEqual(sorted.map((j) => j.id), ["b", "c", "a"]);
  assert.deepStrictEqual(jobsMod.jobCounts(list), { running: 1, settled: 2 });
  assert.strictEqual(jobsMod.jobLabel("cd /tmp && npm test"), "npm test");
  assert.strictEqual(jobsMod.jobLabel("export A=1\nnode tools/smoke.js"), "node tools/smoke.js");
  assert.strictEqual(jobsMod.formatJobDuration(65_000), "01:05");
  assert.strictEqual(jobsMod.jobDetail({ status: "exited", exitCode: 0, startedAt: now - 2000, endedAt: now }, now), "退出 0 · 00:02");
});

// ---------- 会话搜索 ----------

check("会话过滤按标题或 id", () => {
  const sessions = [
    { id: "s-20260101_000001-ab", title: "修界面" },
    { id: "s-20260202_000002-cd", title: "任务 tab" }
  ];
  assert.strictEqual(sessionsMod.filterSessions(sessions, "界面").length, 1);
  assert.strictEqual(sessionsMod.filterSessions(sessions, "000002").length, 1);
  assert.strictEqual(sessionsMod.filterSessions(sessions, "").length, 2);
});

// ---------- 工具行语义分段 ----------

check("工具行按语义分段", () => {
  const view = toolViewOf({ name: "shell", arguments: { command: "echo hi" }, preview: '{"stdout":"hi","exitCode":0}', ok: true });
  const labels = view.output.map((s) => s.label);
  assert(labels.includes("stdout"), JSON.stringify(view.output));
  const editView = toolViewOf({ name: "edit", arguments: { path: "a.js", oldString: "x", newString: "y" } });
  assert.deepStrictEqual(editView.input.map((s) => s.label), ["路径", "替换前", "替换后"]);
});

// ---------- 转录增量渲染与折叠状态 ----------

check("转录渲染：节点复用、折叠不丢失", () => {
  const wrap = new FakeNode("div");
  const containerEl = new FakeNode("div");
  wrap.appendChild(containerEl);
  let folds = 0;
  const transcript = createTranscript({
    obsidian: { MarkdownRenderer: { render: (app, text, target) => { target.textContent = text; } } },
    app: {},
    component: {},
    containerEl,
    onFoldChange: () => {
      folds += 1;
    }
  });
  const vm = () => ({
    env: { name: "test" },
    sessionId: "s1",
    running: false,
    records: sampleRecords,
    sessions: [],
    lastUsage: undefined,
    canContinue: false,
    profile: { provider: "p", model: "m" },
    tools: []
  });
  transcript.render(vm());
  const firstChild = containerEl.children[0];
  assert(firstChild, "应渲染出至少一个节点");
  // 同样的数据再渲染一次：节点对象应当被复用
  transcript.render(vm());
  assert.strictEqual(containerEl.children[0], firstChild, "签名未变时应复用原节点");
  // 找到「列目录」用户气泡后面的过程块，点开它的头部
  const userNode = containerEl.children.find((node) => node.className.includes("sc-user"));
  assert(userNode, "应有用户气泡");
  const userIndex = containerEl.children.indexOf(userNode);
  const block = containerEl.children[userIndex + 1];
  assert(block.className.includes("sc-process"), "用户气泡后面应是过程块");
  const head = block.children[0];
  head.click();
  assert.strictEqual(sessionStore.get("cell.fold.t:s1:1:b0"), "1", "折叠状态应写进 sessionStorage");
  assert.strictEqual(folds, 1, "折叠切换应通知调用方重绘（否则单击看起来没反应）");
  transcript.render(vm());
  const afterOpen = containerEl.children[userIndex + 1];
  assert.strictEqual(afterOpen.className.includes("sc-process"), true, `块节点 class=${afterOpen.className}`);
  assert.notStrictEqual(afterOpen, block, "展开状态改变后节点重建");
  assert(afterOpen.children[1], `展开后应渲染过程行容器 children=${afterOpen.children.length}`);
  assert.strictEqual(afterOpen.children[1].children.length, 2, "过程块里有两行（思考 + 工具）");
  transcript.unmount();
});

check("折叠点击：过程块头部与内部折叠行都能切换并触发重绘", () => {
  sessionStore.clear();
  const wrap = new FakeNode("div");
  const containerEl = new FakeNode("div");
  wrap.appendChild(containerEl);
  let folds = 0;
  const transcript = createTranscript({
    obsidian: { MarkdownRenderer: { render: (app, text, target) => { target.textContent = text; } } },
    app: {},
    component: {},
    containerEl,
    onFoldChange: () => {
      folds += 1;
    }
  });
  const vm = () => ({
    env: { name: "test" },
    sessionId: "s3",
    running: false,
    records: sampleRecords,
    sessions: [],
    canContinue: false,
    profile: { provider: "p", model: "m" },
    tools: []
  });
  transcript.render(vm());
  const userIndex = containerEl.children.findIndex((node) => node.className.includes("sc-user"));
  const block = containerEl.children[userIndex + 1];
  // 1) 点过程块头部展开
  block.children[0].click();
  assert.strictEqual(folds, 1);
  transcript.render(vm());
  const openBlock = containerEl.children[userIndex + 1];
  const rows = openBlock.children[1];
  assert(rows, "展开后应有过程行容器");
  // 2) 点内部思考行的头部展开
  const thinkRow = rows.children[0];
  const thinkHead = thinkRow.children[0];
  thinkHead.click();
  assert.strictEqual(folds, 2);
  transcript.render(vm());
  const thinkAfter = containerEl.children[userIndex + 1].children[1].children[0];
  assert.strictEqual(thinkAfter.children.length, 2, "思考行展开后应有折叠头 + 正文");
  // 3) 再点一次折叠回去
  thinkAfter.children[0].click();
  assert.strictEqual(folds, 3);
  transcript.render(vm());
  const thinkClosed = containerEl.children[userIndex + 1].children[1].children[0];
  assert.strictEqual(thinkClosed.children.length, 1, "再次点击应收起");
  transcript.unmount();
});

check("转录增量：appendDelta 只更新 live 文本", () => {
  const wrap = new FakeNode("div");
  const containerEl = new FakeNode("div");
  wrap.appendChild(containerEl);
  const transcript = createTranscript({
    obsidian: { MarkdownRenderer: { render: (app, text, target) => { target.textContent = text; } } },
    app: {},
    component: {},
    containerEl
  });
  const vm = {
    env: { name: "test" },
    sessionId: "s2",
    running: true,
    live: { text: "你", reasoning: "", toolCalls: [], activeTool: null },
    records: [rec(1, "message/user", { text: "hi" }), rec(2, "turn/start", { turnId: "t" })],
    sessions: [],
    canContinue: false,
    profile: { provider: "p", model: "m" },
    tools: []
  };
  transcript.render(vm);
  assert.strictEqual(transcript.appendDelta({ type: "text", text: "好" }), true);
  const liveRow = containerEl.children.find((node) => node.className.includes("sc-live"));
  assert(liveRow, "应存在 live 正文行");
  const textNode = liveRow.children.find((node) => node.className.includes("sc-live-text"));
  assert.strictEqual(textNode.textContent, "你好");
  // 流式思考：折叠行在「正在执行」过程块的 live 槽里，默认收起，不自动铺开
  assert.strictEqual(transcript.appendDelta({ type: "thinking", text: "先想一想" }), true);
  const slot = (function find(node) {
    if (node.className && String(node.className).includes("sc-live-slot")) return node;
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  })(containerEl);
  assert(slot, "运行中的过程块应有 live 槽");
  const thinkFold = slot.children.find((node) => node.className.includes("sc-live-think"));
  assert(thinkFold, "应有流式思考折叠行（在过程块内）");
  const thinkPre = thinkFold.children[1];
  assert.strictEqual(thinkPre.style.display, "none", "流式思考默认收起");
  const thinkHead = thinkFold.children[0];
  assert.strictEqual(thinkHead.children[1].textContent, "思考");
  assert(thinkHead.children[2].textContent.includes("先想一想"), "折叠摘要应显示思考首句");
  const liveHead = slot.children.find((node) => node.className.includes("sc-live-head"));
  assert(liveHead && liveHead.textContent.includes("生成中"), "「生成中」应在过程块内");
  assert(slot.children.indexOf(thinkFold) < slot.children.indexOf(liveHead), "思考折叠行应在「生成中」上方");
  // 点开后展开并写入 sessionStorage
  thinkHead.click();
  assert.strictEqual(sessionStore.get("cell.fold.live:s2:think"), "1");
  transcript.unmount();
});

// ---------- 图片附件：宿主存储与投影 ----------

check("附件存储：准入、内容寻址、幂等、拒绝坏文件", () => {
  const fs = require("fs");
  const os = require("os");
  const zlib = require("zlib");
  const { AttachmentStore } = require(path.join(ROOT, "src", "host", "attachments.js"));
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
  const dir = path.join(ROOT, ".tmp", `att-test-${process.pid}-${Date.now()}`);
  const store = new AttachmentStore(dir);
  try {
    const buf = png(4, 3);
    const ref = store.admit(buf, "shot.png");
    assert(/^sha256:[0-9a-f]{64}$/.test(ref.id), "应为内容寻址 id");
    assert.strictEqual(ref.width, 4);
    assert.strictEqual(ref.height, 3);
    assert.strictEqual(ref.name, "shot.png");
    assert(store.has(ref.id));
    assert.strictEqual(store.read(ref.id).length, buf.length);
    assert(store.dataUrl(ref.id).startsWith("data:image/png;base64,"));
    assert.strictEqual(store.admit(buf).id, ref.id, "同字节二次准入拿到同一个 id");
    assert.throws(() => store.admit(Buffer.from("not an image")), /不支持的图片格式/);
    assert.throws(() => store.admit(Buffer.alloc(0)), /图片为空/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check("回合投影：用户消息与插话的图片引用", () => {
  const img = { id: "sha256:" + "a".repeat(64), mediaType: "image/png", bytes: 10, width: 2, height: 1, name: "a.png" };
  const records = [
    rec(1, "message/user", { text: "看图", images: [img] }),
    rec(2, "turn/start", { turnId: "t" }),
    rec(3, "message/user", { text: "插一句", steer: true, images: [img] }),
    rec(4, "turn/request", { turnId: "t", seqs: [3] }),
    rec(5, "message/assistant", { text: "看到了" }),
    rec(6, "turn/end", { turnId: "t", status: "done" })
  ];
  const list = turns.groupTurns(records, false);
  assert.strictEqual(list.length, 1);
  assert.deepStrictEqual(list[0].userImages, [img]);
  const groups = turns.groupsOf(list[0]);
  const said = groups.find((g) => g.kind === "said");
  assert(said && said.images && said.images[0].id === img.id, "读到的插话保留图片引用");
});

check("转录渲染：用户气泡带图片缩略图与缺失占位", () => {
  const wrap = new FakeNode("div");
  const containerEl = new FakeNode("div");
  wrap.appendChild(containerEl);
  const urls = new Map([["sha256:" + "a".repeat(64), "data:image/png;base64,AAAA"]]);
  const transcript = createTranscript({
    obsidian: { MarkdownRenderer: { render: (app, text, target) => { target.textContent = text; } } },
    app: {},
    component: {},
    containerEl,
    attachmentUrl: (id) => urls.get(id) || ""
  });
  const present = { id: "sha256:" + "a".repeat(64), mediaType: "image/png", bytes: 4, width: 2, height: 1, name: "a.png" };
  const missing = { id: "sha256:" + "b".repeat(64), mediaType: "image/png", bytes: 4, width: 2, height: 1, name: "b.png" };
  const vm = {
    env: { name: "test" },
    sessionId: "s4",
    running: false,
    records: [rec(1, "message/user", { text: "看图", images: [present, missing] })],
    sessions: [],
    canContinue: false,
    profile: { provider: "p", model: "m" },
    tools: []
  };
  transcript.render(vm);
  const userNode = containerEl.children.find((node) => node.className.includes("sc-user"));
  const strip = userNode.children.find((node) => node.className.includes("sc-msg-images"));
  assert(strip, "用户气泡应带图片条");
  assert(strip.children.some((node) => node.className.includes("sc-msg-image-link")), "有 url 的图片渲染缩略图");
  assert(strip.children.some((node) => node.textContent.includes("图片缺失")), "取不到 url 的图片显示占位");
  transcript.unmount();
});

console.log(`shell-test ok：${checks.length} 项检查通过`);
for (const name of checks) console.log(`  ✓ ${name}`);
