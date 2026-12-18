/**
 * 工具注册表：read / write / edit / ls / shell / job / apply。
 *
 * 相对路径从插件根（闭包）算起；绝对路径原样使用（vault 笔记是用户数据，用绝对路径或
 * 在 shell 里进 vault）。边界是 OS 权限，不是工具层。
 */
const fs = require("fs");
const path = require("path");
const { tailText } = require("./jobs.js");

const MAX_READ_LINES = 2000;
const MAX_READ_BYTES = 50 * 1024;
const MAX_READ_INPUT = 64 * 1024 * 1024;
const MAX_WRITE = 200_000;
const SHELL_FOREGROUND_SECONDS = 60;
const MAX_SHELL_TIMEOUT_SECONDS = 86_400;

const TOOL_PROMPTS = {
  read: {
    snippet: "读取文件内容；大文件用 offset/limit 按行分段。目录用 ls。",
    guidelines: [
      "看过的内容已经在上下文里；只有确实需要、且上下文里没有的文件才再 read。",
      "需要列目录时用 ls，read 只读文件。"
    ]
  },
  write: {
    snippet: "整文件写入；新建文件、大改用它。",
    guidelines: ["新建文件或整体重写用 write；改局部用 edit。"]
  },
  edit: {
    snippet: "局部替换，oldString 必须恰好出现一次；小改优先用它。",
    guidelines: []
  },
  ls: {
    snippet: "列出目录内容；path 可选，默认插件根目录。返回条目列表（目录带 / 后缀）。",
    guidelines: ["相对路径从插件根算起，绝对路径指向任何地方；列 vault 或系统目录时用绝对路径。"]
  },
  shell: {
    snippet: "在插件根目录里跑命令；默认在前台等 60 秒，超过就转入后台并返回 job id；可传 timeout 秒表示硬上限（到点结束，不转后台）。超过 2000 行或 50KB 保留尾部，完整输出落文件。",
    guidelines: [
      "命令在插件根目录执行；边界是 OS 权限，不是工具。",
      "需要盯住结果就在收据后用 job wait <id>，不要 sleep 轮询，也不要反复 job read。",
      "传了 timeout 就是硬上限；想让服务/长任务继续跑，别传 timeout。"
    ]
  },
  job: {
    snippet: "后台任务：start 启动，list 列出，read 读尾部，wait 等结束，stop 结束。任务跨回合存在，宿主进程退出时结束；热替换不会结束它。",
    guidelines: [
      "要跑长任务、需要之后再看的命令用 job start；一次性且很快结束的命令用 shell。",
      "需要结果用 job wait <id>（有上限，超时返回仍在运行），不要 sleep 轮询。",
      "job read 只回尾部；完整输出在它自己的日志文件里。"
    ]
  },
  apply: {
    snippet: "让源码改动生效：校验 src/ 下源码的语法与 stage/shell 边界并热替换正在运行的代码（必须调用它，改动的源码才会在活的 cell 生效）。源码未变时返回 unchanged 且不换代码。",
    guidelines: [
      "改了 src/ 下源码后调用 apply；apply 失败（语法错误、边界违规、身份文件、运行期自检）时旧代码继续服务，错误回到下一轮上下文。",
      "apply 会结束当前回合并交接给新代码续跑（同一会话、同一历史），不需要再发一条消息确认。",
      "apply 只换 src/ 里的可变源码并重挂所有打开的视图；main.js 是启动层，改它要重新启用插件。"
    ]
  }
};

function lineCount(text) {
  return text === "" ? 0 : text.split("\n").length;
}

function createTools({ cellDir, dataDir, jobs, host, env }) {
  const root = path.resolve(cellDir);

  function resolveTarget(value) {
    const raw = typeof value === "string" ? value.trim() : "";
    if (raw === "") throw new Error("path 不能为空");
    return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  }

  function relativeOf(target) {
    const rel = path.relative(root, target);
    return rel === "" ? "." : rel.startsWith("..") ? target : rel;
  }

  /** manifest.json 与 agent.json 里的身份字段不能由 agent 改写：改了就是换个体/换契约。 */
  function guardIdentity(target, content) {
    const base = path.basename(target);
    if (base !== "manifest.json" && base !== "agent.json") return;
    const parent = path.resolve(path.dirname(target));
    if (parent !== root) return;
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error(`${base} 必须是合法 JSON（身份文件被拒绝写入）`);
    }
    if (base === "agent.json" && parsed.id !== env.cellId) {
      throw new Error(`不能改 agent.json 的 id（当前 ${env.cellId}）；身份只在外部铸造时变更`);
    }
    if (base === "manifest.json" && parsed.id !== env.pluginId) {
      throw new Error(`不能改 manifest.json 的 id（当前 ${env.pluginId}）；插件身份只在安装时确定`);
    }
  }

  const tools = [];
  function define(name, description, parameters, run) {
    const prompt = TOOL_PROMPTS[name];
    tools.push({ name, description, parameters, run, snippet: prompt.snippet, guidelines: prompt.guidelines });
  }

  define(
    "read",
    "读取文件内容。相对路径从插件根算起，绝对路径指向任何地方。大文件用 offset/limit 按行读取；目录请用 ls。",
    {
      type: "object",
      additionalProperties: false,
      required: ["path"],
      properties: {
        path: { type: "string" },
        offset: { type: "integer", minimum: 1, description: "起始行（1-indexed）" },
        limit: { type: "integer", minimum: 1, description: "最多读多少行" }
      }
    },
    async (args) => {
      const target = resolveTarget(args.path);
      let stat;
      try {
        stat = fs.statSync(target);
      } catch {
        throw new Error(`文件不存在：${relativeOf(target)}`);
      }
      if (stat.isDirectory()) throw new Error(`是目录：${relativeOf(target)}；请用 ls`);
      if (stat.size > MAX_READ_INPUT) throw new Error(`文件太大（${stat.size} 字节）`);
      const raw = fs.readFileSync(target, "utf8");
      const lines = raw.split("\n");
      const offset = Math.max(1, Number.isInteger(args.offset) ? args.offset : 1);
      const limit = Math.min(Number.isInteger(args.limit) ? args.limit : MAX_READ_LINES, MAX_READ_LINES);
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      let text = slice.join("\n");
      let truncated = false;
      if (text.length > MAX_READ_BYTES) {
        text = text.slice(0, MAX_READ_BYTES);
        truncated = true;
      }
      if (offset + slice.length - 1 < lines.length) truncated = true;
      const end = offset + slice.length - 1;
      const header = `[${relativeOf(target)} 行 ${offset}-${end} / 共 ${lines.length} 行]\n`;
      return header + text + (truncated ? `\n…（已截断；用 offset/limit 继续）` : "");
    }
  );

  define(
    "write",
    "整文件写入（新建或整体重写）。相对路径从插件根算起，绝对路径指向任何地方。",
    {
      type: "object",
      additionalProperties: false,
      required: ["path", "content"],
      properties: {
        path: { type: "string" },
        content: { type: "string" }
      }
    },
    async (args) => {
      if (typeof args.content !== "string") throw new Error("content 必须是字符串");
      if (args.content.length > MAX_WRITE) throw new Error(`内容太长（上限 ${MAX_WRITE} 字符）`);
      const target = resolveTarget(args.path);
      guardIdentity(target, args.content);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, args.content, "utf8");
      return `已写入 ${relativeOf(target)}（${Buffer.byteLength(args.content, "utf8")} 字节，${lineCount(args.content)} 行）`;
    }
  );

  define(
    "edit",
    "局部替换：oldString 必须在文件里恰好出现一次；小改优先用它。",
    {
      type: "object",
      additionalProperties: false,
      required: ["path", "oldString", "newString"],
      properties: {
        path: { type: "string" },
        oldString: { type: "string" },
        newString: { type: "string" }
      }
    },
    async (args) => {
      if (typeof args.oldString !== "string" || args.oldString === "") throw new Error("oldString 不能为空");
      if (typeof args.newString !== "string") throw new Error("newString 必须是字符串");
      const target = resolveTarget(args.path);
      let content;
      try {
        content = fs.readFileSync(target, "utf8");
      } catch {
        throw new Error(`文件不存在：${relativeOf(target)}`);
      }
      const first = content.indexOf(args.oldString);
      if (first < 0) throw new Error("oldString 在文件里没有出现");
      if (content.indexOf(args.oldString, first + 1) >= 0) throw new Error("oldString 出现不止一次；请给更长的上下文");
      const next = content.slice(0, first) + args.newString + content.slice(first + args.oldString.length);
      if (next.length > MAX_WRITE) throw new Error(`结果太长（上限 ${MAX_WRITE} 字符）`);
      guardIdentity(target, next);
      fs.writeFileSync(target, next, "utf8");
      return `已修改 ${relativeOf(target)}（${Buffer.byteLength(next, "utf8")} 字节）`;
    }
  );

  define(
    "ls",
    "列出目录内容。path 可选，默认插件根目录；相对路径从插件根算起，绝对路径指向任何地方。返回条目列表，目录带 / 后缀。",
    {
      type: "object",
      additionalProperties: false,
      properties: {
        path: { type: "string" }
      }
    },
    async (args) => {
      const raw = typeof args.path === "string" ? args.path.trim() : "";
      const target = raw === "" ? root : resolveTarget(raw);
      let stat;
      try {
        stat = fs.statSync(target);
      } catch {
        throw new Error(`目录不存在：${relativeOf(target)}`);
      }
      if (!stat.isDirectory()) throw new Error(`不是目录：${relativeOf(target)}`);
      const entries = fs.readdirSync(target, { withFileTypes: true });
      entries.sort((a, b) => {
        const ad = a.isDirectory() ? 0 : 1;
        const bd = b.isDirectory() ? 0 : 1;
        return ad !== bd ? ad - bd : a.name.localeCompare(b.name);
      });
      if (entries.length === 0) return `[${relativeOf(target)} 空目录]`;
      const lines = entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
      return `[${relativeOf(target)} 共 ${entries.length} 项]\n${lines.join("\n")}`;
    }
  );

  function summarizeJob(job, info) {
    const tail = jobs.readLog(job.id);
    return `${info.id} [${info.status}${info.exitCode === null ? "" : ` exit=${info.exitCode}`}${info.signal ? ` signal=${info.signal}` : ""}] ${info.label}\n${tail}`;
  }

  define(
    "shell",
    "在插件根目录里跑命令（bash -lc）。默认前台等 60 秒，超过就转入后台并返回 job id；传 timeout（秒）表示硬上限，到点结束、不转后台。输出保留尾部（2000 行 / 50KB），完整日志落 dataDir/jobs/<id>.log。",
    {
      type: "object",
      additionalProperties: false,
      required: ["command"],
      properties: {
        command: { type: "string" },
        timeout: { type: "integer", minimum: 1, maximum: MAX_SHELL_TIMEOUT_SECONDS }
      }
    },
    async (args, ctx) => {
      if (typeof args.command !== "string" || args.command.trim() === "") throw new Error("command 不能为空");
      const job = jobs.start(args.command, {
        cwd: root,
        origin: "shell",
        ...(ctx && typeof ctx.sessionId === "string" ? { sessionId: ctx.sessionId } : {})
      });
      if (Number.isInteger(args.timeout)) {
        const timeoutSeconds = Math.min(Math.max(1, args.timeout), MAX_SHELL_TIMEOUT_SECONDS);
        const info = await jobs.wait(job.id, timeoutSeconds);
        if (info.status === "running") {
          jobs.stop(job.id);
          const tail = jobs.readLog(job.id);
          return { text: `命令超过 ${timeoutSeconds} 秒未结束，已终止。\n${tail}`, isError: true };
        }
        return summarizeJob(job, info);
      }
      const info = await jobs.wait(job.id, SHELL_FOREGROUND_SECONDS);
      if (info.status === "running" || info.status === "stopping") {
        return `命令超过 ${SHELL_FOREGROUND_SECONDS} 秒仍在运行，已转入后台。job id: ${job.id}（用 job wait ${job.id} 等结果，job read ${job.id} 看尾部）\n${jobs.readLog(job.id)}`;
      }
      const text = summarizeJob(job, info);
      return info.exitCode === 0 ? text : { text, isError: true };
    }
  );

  define(
    "job",
    "后台任务：start（command, label?）/ list / read（id）/ wait（id, timeoutSeconds?）/ stop（id）。任务跨回合存在，热替换不结束它。",
    {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["start", "list", "read", "wait", "stop"] },
        command: { type: "string" },
        label: { type: "string" },
        id: { type: "string" },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: 600 }
      }
    },
    async (args, ctx) => {
      const action = args.action;
      if (action === "start") {
        if (typeof args.command !== "string" || args.command.trim() === "") throw new Error("command 不能为空");
        const job = jobs.start(args.command, {
          cwd: root,
          label: args.label,
          origin: "job",
          ...(ctx && typeof ctx.sessionId === "string" ? { sessionId: ctx.sessionId } : {})
        });
        return `已启动 ${job.id}：${job.label}\n用 job wait ${job.id} 等结果，job read ${job.id} 看尾部。`;
      }
      if (action === "list") {
        const list = jobs.list();
        if (list.length === 0) return "没有后台任务";
        return list.map((job) => `${job.id} [${job.status}${job.exitCode === null ? "" : ` exit=${job.exitCode}`}] ${job.label}`).join("\n");
      }
      if (action === "read") {
        if (typeof args.id !== "string") throw new Error("id 不能为空");
        const info = jobs.info(jobs.get(args.id));
        return `${info.id} [${info.status}${info.exitCode === null ? "" : ` exit=${info.exitCode}`}] ${info.label}\n${jobs.readLog(args.id)}`;
      }
      if (action === "wait") {
        if (typeof args.id !== "string") throw new Error("id 不能为空");
        const info = await jobs.wait(args.id, args.timeoutSeconds ?? 60);
        if (info.status === "running") {
          return { text: `${info.id} 仍在运行（已等 ${args.timeoutSeconds ?? 60} 秒）。\n${jobs.readLog(args.id)}`, isError: false };
        }
        return summarizeJob(jobs.get(args.id), info);
      }
      if (action === "stop") {
        if (typeof args.id !== "string") throw new Error("id 不能为空");
        const info = jobs.stop(args.id);
        return `已请求停止 ${info.id}（当前状态 ${info.status}）`;
      }
      throw new Error(`未知 action：${String(action)}`);
    }
  );

  define(
    "apply",
    "校验 src/ 下源码的语法与 stage/shell 边界并热替换正在运行的代码：改完源码后必须调用它。源码未变时返回 unchanged 且不换代码；失败时旧代码继续服务。",
    { type: "object", additionalProperties: false, properties: {} },
    async () => {
      const result = await host.prepareApply();
      if (!result.ok) return { text: `apply 失败：${result.error}`, isError: true };
      const bootNote = result.bootChanged
        ? "\n注意：main.js（启动层）自上次加载后有改动；热替换只换 src/，启动层要重新启用插件才生效。"
        : "";
      if (result.unchanged) {
        if (result.bootChanged) {
          return { text: `apply: src/ 源码未变（unchanged），不换代码。当前工具：${result.tools.join(", ")}${bootNote}`, isError: true };
        }
        return `apply: 源码未变（unchanged），不换代码。当前工具：${result.tools.join(", ")}`;
      }
      return {
        text: `apply: 源码已通过检查（工具：${result.tools.join(", ")}），即将热替换并交接本回合。${bootNote}`,
        handoff: true
      };
    }
  );

  return {
    tools,
    names: tools.map((tool) => tool.name),
    prompts: tools.map((tool) => ({ name: tool.name, snippet: tool.snippet, guidelines: tool.guidelines })),
    byName: new Map(tools.map((tool) => [tool.name, tool]))
  };
}

module.exports = { createTools, TOOL_PROMPTS, MAX_READ_BYTES };
