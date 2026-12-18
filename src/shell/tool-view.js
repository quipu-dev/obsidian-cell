/**
 * 工具行展开后的正文：把工具的参数与结果按语义分段，变成人读得懂的部分。
 *
 * 宿主把结果存成一段文本；本模块只决定怎么呈现。纯函数，无 DOM。
 * 原始文本仍保留在末尾的"原始数据"里：已知工具未来可能多字段，未知工具只有原形。
 */

function asRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

function stringOf(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function pretty(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return "";
  }
}

function facts(parts) {
  return parts.filter((part) => part !== undefined && part !== "").join(" · ");
}

function meta(label, text) {
  return { label, kind: "meta", text };
}

function genericArguments(args) {
  const out = [];
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string") {
      out.push({ label: key, kind: value.includes("\n") || value.length > 80 ? "code" : "meta", text: value });
    } else if (typeof value === "number" || typeof value === "boolean") {
      out.push(meta(key, String(value)));
    } else {
      out.push({ label: key, kind: "code", text: pretty(value) });
    }
  }
  return out;
}

function inputSections(name, args) {
  switch (name) {
    case "read": {
      const out = [];
      const path = stringOf(args.path);
      if (path !== undefined) out.push(meta("路径", path));
      const range = facts([
        typeof args.offset === "number" ? `offset ${args.offset}` : undefined,
        typeof args.limit === "number" ? `limit ${args.limit}` : undefined
      ]);
      if (range !== "") out.push(meta("范围", range));
      return out;
    }
    case "write": {
      const out = [];
      const path = stringOf(args.path);
      if (path !== undefined) out.push(meta("路径", path));
      if (typeof args.content === "string") out.push({ label: "内容", kind: "code", text: args.content });
      return out;
    }
    case "edit": {
      const out = [];
      const path = stringOf(args.path);
      if (path !== undefined) out.push(meta("路径", path));
      if (typeof args.oldString === "string") out.push({ label: "替换前", kind: "code", text: args.oldString });
      if (typeof args.newString === "string") out.push({ label: "替换后", kind: "code", text: args.newString });
      return out;
    }
    case "ls": {
      const path = stringOf(args.path);
      return path === undefined ? [] : [meta("路径", path)];
    }
    case "shell": {
      const out = [];
      const command = stringOf(args.command);
      if (command !== undefined) out.push({ label: "命令", kind: "code", text: command });
      if (typeof args.timeout === "number") out.push(meta("超时", `${args.timeout} 秒`));
      return out;
    }
    case "job": {
      const out = [];
      const action = stringOf(args.action);
      if (action !== undefined) out.push(meta("动作", action));
      const id = stringOf(args.id);
      if (id !== undefined) out.push(meta("任务", id));
      const command = stringOf(args.command);
      if (command !== undefined) out.push({ label: "命令", kind: "code", text: command });
      const label = stringOf(args.label);
      if (label !== undefined) out.push(meta("标签", label));
      if (typeof args.timeoutSeconds === "number") out.push(meta("等待", `${args.timeoutSeconds} 秒`));
      return out;
    }
    case "apply":
      return [];
    default:
      return genericArguments(args);
  }
}

function jobList(result) {
  if (!Array.isArray(result.jobs)) return undefined;
  const lines = result.jobs.map((entry) => {
    const job = asRecord(entry);
    if (!job) return pretty(entry);
    const status = stringOf(job.status);
    return `${status === undefined ? "" : `${status} · `}${stringOf(job.label) ?? stringOf(job.command) ?? ""}`;
  });
  return [{ label: "任务", kind: "code", text: lines.join("\n") }];
}

function outputSections(name, result, preview, ok) {
  if (!result) {
    if (preview === "") return [];
    return [{ label: ok === false ? "错误" : "输出", kind: "text", text: preview, ...(ok === false ? { tone: "warn" } : {}) }];
  }
  switch (name) {
    case "read":
      return preview === "" ? [] : [{ label: "内容", kind: "code", text: preview }];
    case "write":
      return [meta("写入", typeof result.bytes === "number" ? `${result.bytes} 字节` : "完成")];
    case "edit":
      return [meta("替换", typeof result.replaced === "number" ? `${result.replaced} 处` : "完成")];
    case "shell": {
      if (result.background === true) return [];
      const out = [];
      const status = facts([
        typeof result.exitCode === "number" ? `退出码 ${result.exitCode}` : undefined,
        result.timedOut === true ? "超时结束" : undefined,
        result.aborted === true ? "已中止" : undefined,
        result.truncated === true ? "输出已截断" : undefined
      ]);
      if (status !== "") out.push(meta("结果", status));
      const stdout = stringOf(result.stdout);
      const stderr = stringOf(result.stderr);
      if (stdout !== undefined) out.push({ label: "stdout", kind: "code", text: stdout });
      if (stderr !== undefined) out.push({ label: "stderr", kind: "code", text: stderr, tone: "warn" });
      if (stdout === undefined && stderr === undefined) out.push({ label: "输出", kind: "text", text: "（没有输出）" });
      const full = stringOf(result.fullOutputPath);
      if (full !== undefined) out.push(meta("完整输出", full));
      return out;
    }
    case "job": {
      const listed = jobList(result);
      if (listed !== undefined) return listed;
      const out = [];
      const status = stringOf(result.status);
      const summary = facts([
        status,
        typeof result.exitCode === "number" ? `退出 ${result.exitCode}` : undefined,
        stringOf(result.signal),
        typeof result.bytes === "number" ? `${result.bytes} 字节` : undefined,
        result.settled === false ? "仍在运行" : undefined
      ]);
      const id = stringOf(result.id);
      if (id !== undefined) out.push(meta("任务", id));
      if (summary !== "") out.push(meta("状态", summary));
      if (typeof result.pid === "number") out.push(meta("pid", String(result.pid)));
      const log = stringOf(result.log);
      if (log !== undefined) out.push(meta("日志", log));
      const tail = stringOf(result.tail) ?? stringOf(result.text);
      if (tail !== undefined) out.push({ label: "日志", kind: "code", text: tail });
      const note = stringOf(result.note);
      if (note !== undefined) out.push({ label: "说明", kind: "text", text: note });
      return out;
    }
    case "apply": {
      if (typeof result.ok === "boolean") return [meta("应用", result.ok ? "成功" : "失败")];
      return [];
    }
    default:
      return [{ label: "结果", kind: "code", text: pretty(result), ...(ok === false ? { tone: "warn" } : {}) }];
  }
}

function parsePreview(preview) {
  if (preview === undefined || preview === "") return undefined;
  try {
    return asRecord(JSON.parse(preview));
  } catch {
    return undefined;
  }
}

function rawSections(input, result) {
  const parts = [];
  const args = asRecord(input.arguments);
  if (args && Object.keys(args).length > 0) parts.push(`输入\n${pretty(args)}`);
  if (input.preview !== undefined && input.preview !== "" && result !== undefined && input.name !== "read") {
    parts.push(`输出（原始）\n${pretty(result)}`);
  }
  return parts.join("\n\n");
}

/** 把一条工具行投成 { input, output, raw } 三段。 */
function toolViewOf(input) {
  const args = asRecord(input.arguments) ?? {};
  const preview = input.preview ?? "";
  const result = parsePreview(input.preview);
  return {
    input: inputSections(input.name, args),
    output: outputSections(input.name, result, preview, input.ok),
    raw: rawSections(input, result)
  };
}

module.exports = { toolViewOf };
