/**
 * 后台任务视图的纯函数：排序、计数、时长、从命令派生标签。
 * 与组件分开，便于测试。
 */

const JOB_LABEL_MAX = 40;

/** shell 提示的初始化行（说明脚本怎么跑，不是它做了什么）。 */
const SETUP_LINE =
  /^(?:set\s+-[^&;]*|export\s+[A-Za-z_][A-Za-z0-9_]*=.*|cd(?:\s+[^&;]+)?\s*(?:&&|;)?|#!.*|#.*)$/;
const CD_PREFIX = /^cd\s+(?:"[^"]*"|'[^']*'|[^&;]+?)\s*(?:&&|;)\s*/;

function truncateLabel(text) {
  return text.length > JOB_LABEL_MAX ? `${text.slice(0, JOB_LABEL_MAX - 1)}…` : text;
}

/** 任务的一行名字：跳过初始化行和 cd 前缀，取第一句有意义的命令。 */
function jobLabel(command) {
  const lines = String(command || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  for (const line of lines) {
    if (SETUP_LINE.test(line)) continue;
    let candidate = line;
    for (;;) {
      const next = candidate.replace(CD_PREFIX, "");
      if (next === candidate) break;
      candidate = next.trim();
    }
    if (candidate !== "") return truncateLabel(candidate);
  }
  return truncateLabel(lines[0] ?? String(command || "").trim());
}

function isJobRunning(job) {
  return job.status === "running" || job.status === "stopping";
}

/** 运行中的在前（按开始顺序），已结束的按结束时间倒序。 */
function sortJobs(jobs) {
  return [...jobs].sort((left, right) => {
    const liveLeft = isJobRunning(left);
    const liveRight = isJobRunning(right);
    if (liveLeft !== liveRight) return liveLeft ? -1 : 1;
    const l = left.startedAt ?? 0;
    const r = right.startedAt ?? 0;
    if (liveLeft) return l - r;
    return (right.endedAt ?? r) - (left.endedAt ?? l);
  });
}

function jobCounts(jobs) {
  let running = 0;
  let settled = 0;
  for (const job of jobs) {
    if (isJobRunning(job)) running += 1;
    else settled += 1;
  }
  return { running, settled };
}

/** mm:ss，超过一小时为 h:mm:ss。 */
function formatJobDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const two = (value) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`;
}

function jobStatusLabel(status) {
  switch (status) {
    case "running":
      return "运行中";
    case "stopping":
      return "正在停止";
    case "exited":
      return "已结束";
    case "stopped":
      return "已停止";
    case "failed":
      return "启动失败";
    default:
      return status;
  }
}

/** 行下方的小字：运行中读秒，已结束写退出事实与时长。 */
function jobDetail(job, now) {
  const started = job.startedAt ?? 0;
  if (isJobRunning(job)) return formatJobDuration(now - started);
  const duration = formatJobDuration((job.endedAt ?? started) - started);
  if (job.signal !== undefined && job.signal !== null) return `${job.signal} · ${duration}`;
  if (job.exitCode !== undefined && job.exitCode !== null) return `退出 ${job.exitCode} · ${duration}`;
  return duration;
}

module.exports = {
  JOB_LABEL_MAX,
  jobLabel,
  isJobRunning,
  sortJobs,
  jobCounts,
  formatJobDuration,
  jobStatusLabel,
  jobDetail
};
