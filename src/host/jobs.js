/**
 * 后台任务：shell 提升上来的长命令和 job 工具直接启动的命令。
 * 任务归宿主（适配层持有同一个实例，跨 apply 热换存活），只有 Obsidian 退出时结束。
 * 每个任务一个进程组，日志落 dataDir/jobs/<id>.log。
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { EventEmitter } = require("events");
const { randomId } = require("./model.js");

const MAX_RUNNING = 8;
const TAIL_BYTES = 50 * 1024;
const TAIL_LINES = 2000;

function tailText(text, bytes, lines) {
  let out = text;
  if (out.length > bytes) out = out.slice(out.length - bytes);
  const split = out.split("\n");
  if (split.length > lines) out = split.slice(split.length - lines).join("\n");
  return out;
}

class JobService extends EventEmitter {
  constructor({ dir }) {
    super();
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
    this.jobs = new Map();
  }

  running() {
    return [...this.jobs.values()].filter((job) => job.status === "running").length;
  }

  start(command, options = {}) {
    const cmd = typeof command === "string" ? command.trim() : "";
    if (cmd === "") throw new Error("command 不能为空");
    if (this.running() >= MAX_RUNNING) throw new Error(`运行中的任务已达上限 ${MAX_RUNNING}`);
    const id = randomId("job");
    const label = typeof options.label === "string" && options.label.trim() !== ""
      ? options.label.trim().slice(0, 40)
      : cmd.split("\n")[0].slice(0, 40);
    const logPath = path.join(this.dir, `${id}.log`);
    const stream = fs.createWriteStream(logPath, { flags: "a" });
    const child = spawn("/bin/bash", ["-lc", cmd], {
      cwd: options.cwd,
      env: process.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const job = {
      id,
      label,
      command: cmd,
      pid: child.pid,
      cwd: options.cwd,
      startedAt: new Date().toISOString(),
      status: "running",
      exitCode: null,
      signal: null,
      logPath,
      child,
      stream,
      /** 被 wait 过的任务结算时不重复通知模型。 */
      waited: false
    };
    this.jobs.set(id, job);
    child.stdout.on("data", (chunk) => stream.write(chunk));
    child.stderr.on("data", (chunk) => stream.write(chunk));
    child.on("error", (error) => {
      stream.write(`\n[spawn error] ${String(error && error.message || error)}\n`);
    });
    child.on("close", (code, signal) => {
      job.exitCode = code;
      job.signal = signal;
      job.status = "exited";
      job.endedAt = new Date().toISOString();
      stream.end();
      this.emit("exit", job);
    });
    return job;
  }

  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`没有这个任务：${String(id)}`);
    return job;
  }

  list() {
    return [...this.jobs.values()].map((job) => this.info(job));
  }

  info(job) {
    return {
      id: job.id,
      label: job.label,
      command: job.command,
      status: job.status,
      exitCode: job.exitCode,
      signal: job.signal,
      pid: job.pid,
      startedAt: job.startedAt,
      ...(job.endedAt ? { endedAt: job.endedAt } : {})
    };
  }

  readLog(id, tailBytes = TAIL_BYTES) {
    const job = this.get(id);
    let raw = "";
    try {
      raw = fs.readFileSync(job.logPath, "utf8");
    } catch {
      raw = "";
    }
    if (raw.length > tailBytes) raw = raw.slice(raw.length - tailBytes);
    return tailText(raw, tailBytes, TAIL_LINES);
  }

  wait(id, timeoutSeconds = 60) {
    const job = this.get(id);
    job.waited = true;
    if (job.status !== "running") return Promise.resolve(this.info(job));
    const ms = Math.min(Math.max(1, Number(timeoutSeconds) || 60), 600) * 1000;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.off("exit", onExit);
        resolve(this.info(job));
      };
      const onExit = (exited) => {
        if (exited.id === id) finish();
      };
      const timer = setTimeout(finish, ms);
      this.on("exit", onExit);
    });
  }

  stop(id) {
    const job = this.get(id);
    if (job.status !== "running") return this.info(job);
    try {
      process.kill(-job.pid, "SIGTERM");
    } catch {
      try { job.child.kill("SIGTERM"); } catch { /* already gone */ }
    }
    return this.info(job);
  }
}

module.exports = { JobService, tailText };
