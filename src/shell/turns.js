/**
 * 会话记录 → 回合（turn）投影：纯函数，不依赖 DOM 或注入的 ctx。
 *
 * 记录形状是统一会话格式：`{type, seq, time, data}`（见 src/host/session.js）。
 * 一条非插话的 message/user 开一个回合；回合里的思考、工具、上下文块与通知是
 * 过程行（row），模型文本与读到后的插话是气泡（bubble）。气泡把过程区分隔成若干块，
 * 这样 "说一句 → 做一段 → 再说一句" 的顺序天然保留，渲染层不需要猜归属。
 * 同一份投影同时服务正在运行的回合和重新读出的历史，两者渲染一致。
 */

const TOOL_TITLES = {
  read: "读取",
  write: "写入",
  edit: "编辑",
  ls: "列表",
  shell: "命令",
  job: "任务",
  apply: "应用"
};

const BLOCK_LABELS = {
  system_prompt: "系统提示词",
  cell_identity: "细胞身份",
  project_instructions: "项目约定",
  tool_catalog: "工具目录",
  job: "后台任务"
};

function ms(record) {
  return typeof record.time === "number" && Number.isFinite(record.time) ? record.time : undefined;
}

function dataOf(record) {
  return record.data !== null && typeof record.data === "object" && !Array.isArray(record.data) ? record.data : {};
}

function asRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function asString(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function firstLine(text) {
  const index = text.indexOf("\n");
  return index === -1 ? text : text.slice(0, index);
}

function firstContentLine(text) {
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim() !== "") return line.trim();
  }
  return "";
}

/** 思考行折叠时的一行摘要：正在运行时优先用最后完成的段落，避免每 token 抖动。 */
function latestCompletedParagraphFirstLine(text) {
  let summary = "";
  let paragraphStart = 0;
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g;
  for (;;) {
    const next = separator.exec(text);
    const paragraphEnd = next === null ? text.length : next.index + next[0].indexOf("\n");
    const newline = text.indexOf("\n", paragraphStart);
    if (newline !== -1 && newline <= paragraphEnd) {
      const candidate = text.slice(paragraphStart, newline).trim();
      if (candidate !== "") summary = candidate;
    }
    if (next === null) return summary;
    paragraphStart = next.index + next[0].length;
  }
}

function thinkingSummary(text, running) {
  const source = running ? latestCompletedParagraphFirstLine(text) || firstContentLine(text) : firstContentLine(text);
  return source.replaceAll("**", "").trim();
}

/** 模型思考可能带 <signature> 块；它不进界面。 */
function reasoningText(text) {
  const value = String(text || "");
  const opening = "<signature>";
  const closing = "</signature>";
  if (!value.startsWith(opening)) return value;
  const end = value.indexOf(closing, opening.length);
  if (end === -1) return "";
  let start = end + closing.length;
  while (start < value.length && (value[start] === "\n" || value[start] === "\r")) start += 1;
  return value.slice(start);
}

function toolTitle(name) {
  return TOOL_TITLES[name] ?? name;
}

/** 工具行的一行摘要（折叠时可见）：路径或命令首行。 */
function toolSummary(name, args) {
  const record = asRecord(args);
  switch (name) {
    case "read":
    case "write":
    case "edit":
    case "ls":
      return asString(record.path) ?? ".";
    case "shell": {
      const command = asString(record.command) ?? "";
      return firstLine(command).slice(0, 60);
    }
    case "job": {
      const action = asString(record.action) ?? "";
      const id = asString(record.id);
      return [action, id].filter(Boolean).join(" ");
    }
    default: {
      const first = Object.values(record)[0];
      return typeof first === "string" ? first.slice(0, 60) : "";
    }
  }
}

function formatDuration(value) {
  if (!Number.isFinite(value) || value < 0) return undefined;
  if (value < 1000) return `${Math.round(value)}ms`;
  if (value < 59_950) return `${(value / 1000).toFixed(1)}s`;
  const total = Math.round(value / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}m${seconds}s`;
}

/** 整秒时钟：正在运行的回合用，不跳小数。 */
function formatElapsed(value) {
  const total = Math.max(0, Math.floor(value / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m${String(seconds).padStart(2, "0")}s`;
  if (minutes > 0) return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

/**
 * 上下文块的过程行：标题跟 node 宿主的转录一致（X已装载 / X已更新 / X已结束），
 * 系统提示词这一块本身就叫「系统提示词」。更新行带集合变化的摘要（新增 · 移除）。
 */
function contextRowOf(data, time) {
  const block = typeof data.block === "string" ? data.block : "";
  const mode = data.mode === "event" ? "event" : data.mode === "update" ? "update" : "load";
  const label = BLOCK_LABELS[block] || "身份 / 约定 / 工具目录";
  const title =
    block === "system_prompt"
      ? BLOCK_LABELS.system_prompt
      : mode === "event"
        ? `${label}已结束`
        : mode === "update"
          ? `${label}已更新`
          : `${label}已装载`;
  const summary = changeOf(data.change);
  return {
    kind: "context",
    title,
    mode,
    ...(summary === "" ? {} : { summary }),
    text: typeof data.text === "string" ? data.text : "",
    ...(time === undefined ? {} : { time })
  };
}

/** `data.change` 的折叠摘要：「新增 a、b · 移除 c」；没有变化时为空串。 */
function changeOf(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "";
  const list = (entry) => (Array.isArray(entry) ? entry.filter((name) => typeof name === "string") : []);
  const added = list(value.added);
  const removed = list(value.removed);
  return [added.length > 0 ? `新增 ${added.join("、")}` : "", removed.length > 0 ? `移除 ${removed.join("、")}` : ""]
    .filter((part) => part !== "")
    .join(" · ");
}

/**
 * 上下文装载的投影：会话日志里最后一条 session/prompt 是冻住的系统提示词，
 * 模型每轮先读到它，但它是会话级记录、不在任何回合里。合成最前面的
 * system_prompt 上下文块，装载回合与历史才和模型读到的四块一致。
 */
function withSystemPrompt(records) {
  let prompt;
  for (const record of records) {
    if (record.type === "session/prompt") prompt = record;
  }
  if (prompt === undefined) return records;
  const text = dataOf(prompt).text;
  if (typeof text !== "string" || text === "") return records;
  return [
    {
      type: "message/context",
      seq: typeof prompt.seq === "number" ? prompt.seq : 0,
      ...(prompt.time === undefined ? {} : { time: prompt.time }),
      data: { block: "system_prompt", mode: "load", text }
    },
    ...records
  ];
}

/**
 * 把一条回合的记录投影成 pieces（按发生顺序）。
 * 返回值：{ kind: "row", row } | { kind: "answer", block } | { kind: "said", text, images? }
 */
function buildPieces(body, running, delivered) {
  const pieces = [];
  const openTools = [];

  // 工具结果先按 toolCallId 归并到对应的调用上：`tool/result` 是结果行，
  // `message/tool` 是对话里的工具消息（两者都带 toolCallId；前者优先）。
  const results = new Map();
  for (const record of body) {
    const data = dataOf(record);
    if (typeof data.toolCallId !== "string") continue;
    if (record.type === "tool/result") {
      results.set(data.toolCallId, { ok: data.ok === true, preview: typeof data.preview === "string" ? data.preview : "" });
    } else if (record.type === "message/tool" && !results.has(data.toolCallId)) {
      results.set(data.toolCallId, {
        ok: data.isError !== true,
        preview: typeof data.text === "string" ? data.text : ""
      });
    }
  }

  for (const record of body) {
    const data = dataOf(record);
    const time = ms(record);
    if (record.type === "message/assistant") {
      const reasoning = reasoningText(data.reasoning || "");
      if (reasoning.trim() !== "") {
        pieces.push({
          kind: "row",
          row: {
            kind: "thinking",
            text: reasoning,
            summary: thinkingSummary(reasoning, running),
            ...(time === undefined ? {} : { time })
          }
        });
      }
      if (Array.isArray(data.toolCalls)) {
        for (const call of data.toolCalls) {
          if (!call || typeof call !== "object") continue;
          const result = results.get(call.id);
          const row = {
            kind: "tool",
            toolCallId: call.id,
            name: call.name || "unknown",
            summary: toolSummary(call.name || "unknown", call.arguments),
            arguments: call.arguments,
            ...(time === undefined ? {} : { time })
          };
          if (result) {
            row.ok = result.ok;
            row.preview = result.preview;
          }
          pieces.push({ kind: "row", row });
          if (!result) openTools.push(row);
        }
      }
      if (typeof data.text === "string" && data.text.trim() !== "") {
        pieces.push({
          kind: "answer",
          block: {
            text: data.text,
            ...(time === undefined ? {} : { time })
          }
        });
      }
      continue;
    }

    if (record.type === "message/context") {
      pieces.push({ kind: "row", row: contextRowOf(data, time) });
      continue;
    }

    if (record.type === "message/notice") {
      pieces.push({
        kind: "row",
        row: { kind: "notice", text: data.text || "", ...(time === undefined ? {} : { time }) }
      });
      continue;
    }

    if (record.type === "message/user" && data.steer === true) {
      if (delivered && !delivered.has(record.seq)) continue;
      pieces.push({
        kind: "said",
        text: data.text || "",
        ...(Array.isArray(data.images) && data.images.length > 0 ? { images: data.images } : {}),
        ...(time === undefined ? {} : { time })
      });
      continue;
    }
  }

  // 已结束的回合里还有没结算的工具行：被中断了。
  if (!running) {
    for (const row of openTools) {
      if (row.ok === undefined) {
        row.ok = false;
        if (row.preview === undefined) row.preview = "（这次工具调用没有结果：回合在执行中被中断。它可能已经生效，也可能没有。）";
      }
    }
  }
  return pieces;
}

/**
 * 把记录流分组为回合。每个回合以一条非插话的 message/user 开始；插话留在它
 * 所在回合里（说在哪，过程块就在哪劈开）。没有用户消息的头部（会话安装上下文）
 * 单独形成 loadOnly 回合。
 */
function groupTurns(records, running) {
  const view = withSystemPrompt(records);
  const drafts = [];
  let current = { user: undefined, body: [] };
  const delivered = deliveredSteerSeqs(records);

  for (const record of view) {
    const data = dataOf(record);
    if (record.type === "message/user" && data.steer !== true) {
      drafts.push(current);
      current = { user: record, body: [] };
      continue;
    }
    current.body.push(record);
  }
  drafts.push(current);
  if (drafts.length > 0 && drafts[0].user === undefined && drafts[0].body.length === 0) drafts.shift();

  const turns = drafts.map((draft, index) => buildTurn(draft, index, running && index === drafts.length - 1, delivered));
  return turns.filter((turn) => turn !== null);
}

/** 被 turn/request 的 data.seqs 带走、模型读到的插话 seq 集合。 */
function deliveredSteerSeqs(records) {
  const delivered = new Set();
  for (const record of records) {
    if (record.type !== "turn/request") continue;
    const seqs = dataOf(record).seqs;
    if (!Array.isArray(seqs)) continue;
    for (const seq of seqs) if (typeof seq === "number") delivered.add(seq);
  }
  return delivered;
}

function buildTurn(draft, index, activeNow, delivered) {
  const body = draft.body;
  let end;
  let interrupted;
  for (const record of body) {
    if (record.type === "turn/end") end = record;
    else if (record.type === "turn/interrupt") interrupted = record;
    else if (record.type === "turn/start" || record.type === "turn/resume") {
      end = undefined;
      interrupted = undefined;
    }
  }

  let status;
  let reason;
  if (end) {
    const data = dataOf(end);
    reason = data.reason;
    if (data.status === "interrupted") status = reason === "crash" || reason === "reload" ? "pending" : "stopped";
    else status = "done";
  } else if (activeNow) {
    status = "running";
  } else if (interrupted) {
    status = "stopped";
    reason = dataOf(interrupted).reason || "crash";
  } else if (draft.user !== undefined) {
    status = "pending";
  } else {
    status = "done";
  }

  const running = status === "running";
  const pieces = buildPieces(body, running, delivered);

  // 插话：没被任何请求带走的（未读到）附在回合答案之后，不算过程边界。
  const unread = [];
  for (const record of body) {
    const data = dataOf(record);
    if (record.type === "message/user" && data.steer === true && !delivered.has(record.seq)) {
      unread.push({
        text: data.text || "",
        ...(Array.isArray(data.images) && data.images.length > 0 ? { images: data.images } : {}),
        ...(ms(record) === undefined ? {} : { time: ms(record) })
      });
    }
  }

  const calls = [];
  for (const piece of pieces) {
    if (piece.kind === "row" && piece.row.kind === "tool") calls.push(piece.row);
  }
  const times = body.map(ms).filter((value) => typeof value === "number");
  const endedAt = times.length > 0 ? times[times.length - 1] : undefined;

  const rows = pieces.filter((piece) => piece.kind === "row").map((piece) => piece.row);
  const loadOnly =
    draft.user === undefined &&
    rows.length > 0 &&
    rows.every((row) => row.kind === "context" && row.mode === "load");

  const userData = draft.user === undefined ? {} : dataOf(draft.user);
  return {
    index,
    running,
    status,
    ...(reason === undefined ? {} : { reason }),
    ...(draft.user === undefined ? {} : { user: userData.text || "" }),
    ...(draft.user === undefined || !Array.isArray(userData.images) || userData.images.length === 0
      ? {}
      : { userImages: userData.images }),
    loadOnly,
    ...(draft.user === undefined ? {} : { startedAt: ms(draft.user) }),
    ...(endedAt === undefined ? {} : { endedAt }),
    pieces,
    unread,
    steps: calls.length,
    tools: [...new Set(calls.map((call) => call.name))]
  };
}

/** 折叠时的一行头部标签：状态、时长、步数、工具名。 */
function turnLabelEntries(turn) {
  const state =
    turn.status === "running"
      ? "正在执行"
      : turn.status === "pending"
        ? turn.reason === "reload"
          ? "热替换中 · 等待续跑"
          : turn.reason === "crash"
            ? "意外中断 · 等待续跑"
            : "等待续跑"
        : turn.status === "stopped"
          ? turn.reason === undefined || turn.reason === "user"
            ? "已停止"
            : "已中断"
          : "已完成";
  const parts = [{ text: state, kind: "state" }];
  const duration =
    turn.startedAt === undefined || turn.endedAt === undefined
      ? undefined
      : formatDuration(Math.max(0, turn.endedAt - turn.startedAt));
  if (duration !== undefined && turn.status !== "running") parts.push({ text: duration, kind: "duration" });
  if (turn.steps > 0) parts.push({ text: `${turn.steps} 步`, kind: "steps" });
  if (turn.tools.length > 0) parts.push({ text: turn.tools.map(toolTitle).join("、"), kind: "tools" });
  return parts;
}

function turnLabel(turn) {
  return turnLabelEntries(turn)
    .map((part) => part.text)
    .join(" · ");
}

/** 把回合的 pieces 按"过程行聚块、气泡断开"归组，供渲染层按顺序画。 */
function groupsOf(turn) {
  const groups = [];
  for (const piece of turn.pieces) {
    if (piece.kind === "row") {
      const tail = groups[groups.length - 1];
      if (tail && tail.kind === "rows") tail.rows.push(piece.row);
      else groups.push({ kind: "rows", rows: [piece.row] });
      continue;
    }
    if (piece.kind === "answer") {
      groups.push({ kind: "answer", block: piece.block });
      continue;
    }
    if (piece.kind === "said") {
      groups.push({ kind: "said", text: piece.text, ...(piece.images ? { images: piece.images } : {}) });
    }
  }
  return groups;
}

module.exports = {
  groupTurns,
  groupsOf,
  buildPieces,
  buildTurn,
  turnLabel,
  turnLabelEntries,
  toolTitle,
  toolSummary,
  thinkingSummary,
  reasoningText,
  formatDuration,
  formatElapsed,
  deliveredSteerSeqs
};
