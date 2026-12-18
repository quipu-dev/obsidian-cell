/**
 * 任务 tab：宿主级后台任务的名册、日志尾巴、停止与清空。
 * 只依赖注入的 ctx；纯规则在 ./jobs.js。
 */
const { el } = require("./transcript.js");
const {
  jobLabel,
  isJobRunning,
  sortJobs,
  jobCounts,
  jobDetail,
  jobStatusLabel
} = require("./jobs.js");

const OUTPUT_POLL_MS = 900;
const JOB_GLYPH = {
  running: "◌",
  stopping: "◌",
  exited: "✓",
  stopped: "✗",
  failed: "✗"
};

function createJobsPane({ ctx }) {
  const root = el("div", "sc-pane sc-jobs");
  const head = el("div", "sc-jobs-head");
  const summary = el("span", "sc-muted");
  const clearBtn = el("button", "sc-btn sc-mini", "清空已结束");
  clearBtn.type = "button";
  head.appendChild(summary);
  head.appendChild(clearBtn);
  root.appendChild(head);
  const list = el("ul", "sc-jobs-list");
  list.style.listStyle = "none";
  list.style.margin = "0";
  list.style.padding = "0";
  root.appendChild(list);
  const empty = el("div", "sc-muted");
  root.appendChild(empty);

  let active = false;
  let expandedId = null;
  let stick = true;
  let output = null; // { id, text, bytes, truncated }
  let stopState = null; // { id, phase }
  let clearArmed = false;
  let now = Date.now();
  let timer = null;
  let pollTimer = null;

  function jobsApi() {
    return ctx.jobs || null;
  }

  function refresh() {
    if (ctx.viewModel) update(ctx.viewModel());
  }

  clearBtn.addEventListener("click", () => {
    const api = jobsApi();
    if (!api) return;
    if (!clearArmed) {
      clearArmed = true;
      refresh();
      return;
    }
    clearArmed = false;
    const result = api.clear();
    if (result && result.ok === false) ctx.notice(`清空失败：${result.error}`);
    refresh();
  });

  function loadOutput(id) {
    const api = jobsApi();
    if (!api) return;
    const result = api.output(id);
    if (!result) return;
    if (output && output.id === id && output.bytes === result.bytes && output.text === result.text) return;
    const changed = !output || output.id !== id;
    output = { id: result.id ?? id, text: result.text || "", bytes: result.bytes || 0, truncated: result.truncated === true };
    void changed;
    refresh();
  }

  function setExpanded(id) {
    expandedId = expandedId === id ? null : id;
    output = null;
    stick = true;
    restartPolling();
    if (expandedId !== null) loadOutput(expandedId);
    refresh();
  }

  function restartPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    if (!active || expandedId === null) return;
    const api = jobsApi();
    const jobs = api ? api.list() : [];
    const job = jobs.find((entry) => entry.id === expandedId);
    if (job && isJobRunning(job)) {
      pollTimer = setInterval(() => loadOutput(expandedId), OUTPUT_POLL_MS);
    }
  }

  function ensureTick() {
    if (timer) clearInterval(timer);
    timer = null;
    if (!active) return;
    now = Date.now();
    const api = jobsApi();
    const jobs = api ? api.list() : [];
    if (jobCounts(jobs).running === 0) return;
    timer = setInterval(() => {
      now = Date.now();
      refresh();
    }, 1000);
  }

  function setActive(value) {
    if (active === value) return;
    active = value;
    ensureTick();
    restartPolling();
    if (active) refresh();
  }

  /** 从转录跳到一个任务（工具结果标了 job id）：切过来并展开它。 */
  function focus(id) {
    if (typeof id !== "string" || id === "") return;
    expandedId = id;
    output = null;
    stick = true;
    active = true;
    ensureTick();
    restartPolling();
    loadOutput(id);
    refresh();
  }

  function stopButton(job) {
    const armed = stopState && stopState.id === job.id && stopState.phase === "armed";
    const pending = stopState && stopState.id === job.id && stopState.phase === "pending";
    const button = el(
      "button",
      "sc-btn sc-mini sc-job-stop",
      armed ? "确认停止" : pending ? "停止中…" : "停止"
    );
    button.type = "button";
    button.disabled = pending;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const api = jobsApi();
      if (!api) return;
      if (!armed) {
        stopState = { id: job.id, phase: "armed" };
        refresh();
        return;
      }
      stopState = { id: job.id, phase: "pending" };
      refresh();
      const result = api.stop(job.id);
      if (result && result.ok === false) {
        stopState = null;
        ctx.notice(`停止失败：${result.error}`);
      }
      refresh();
    });
    return button;
  }

  function rowOf(job, vm) {
    const running = isJobRunning(job);
    const open = expandedId === job.id;
    const label = job.label ?? jobLabel(job.command);
    const showCommand = job.command && job.command.trim() !== "" && job.command.trim() !== label;

    const li = el("li", "sc-job");
    li.dataset.status = job.status;
    const line = el("div", "sc-job-line");
    const main = el("button", "sc-job-main");
    main.type = "button";
    main.setAttribute("aria-expanded", open ? "true" : "false");
    const glyph = el("span", "sc-glyph", JOB_GLYPH[job.status] ?? "◌");
    glyph.dataset.status = running ? "running" : job.status === "stopped" ? "failed" : "ok";
    main.appendChild(glyph);
    main.appendChild(el("span", "sc-job-label", label));
    if (job.origin === "shell") main.appendChild(el("span", "sc-job-tag", "自动"));
    const detail = el("span", "sc-job-detail", jobDetail(job, now));
    detail.title = jobStatusLabel(job.status);
    main.appendChild(detail);
    main.appendChild(el("span", "sc-chevron", open ? "⌄" : "›"));
    main.addEventListener("click", () => setExpanded(job.id));
    line.appendChild(main);
    if (running) line.appendChild(stopButton(job));
    li.appendChild(line);

    if (showCommand) li.appendChild(el("div", "sc-job-command", job.command));
    const source =
      vm && job.sessionId && job.sessionId !== vm.sessionId
        ? (vm.sessions.find((s) => s.id === job.sessionId)?.title || "其它会话")
        : null;
    if (source) li.appendChild(el("div", "sc-job-source", `来源会话：${source}`));

    if (open) {
      const box = el("div", "sc-job-output");
      const full = el("div", "sc-job-full");
      full.appendChild(el("span", "sc-tool-label", "命令"));
      full.appendChild(el("pre", "sc-pre sc-code", job.command || ""));
      full.appendChild(el("span", "sc-job-id", job.id));
      box.appendChild(full);
      if (output && output.id === job.id && output.truncated) {
        box.appendChild(el("div", "sc-muted sc-job-gap", "只显示日志末尾，较早的输出已经不在这个面板里。"));
      }
      const pre = el("pre", "sc-pre sc-job-log", output && output.id === job.id ? output.text : "");
      pre.addEventListener("scroll", () => {
        stick = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 8;
      });
      box.appendChild(pre);
      if (output && output.id === job.id && output.text === "") {
        box.appendChild(el("div", "sc-muted sc-job-gap", "（还没有输出）"));
      }
      li.appendChild(box);
      if (stick) {
        setTimeout(() => {
          pre.scrollTop = pre.scrollHeight;
        }, 0);
      }
    }
    return li;
  }

  function update(vm) {
    const api = jobsApi();
    const jobs = api ? sortJobs(api.list()) : [];
    const counts = jobCounts(jobs);
    summary.textContent =
      (counts.running > 0 ? `${counts.running} 个进行中` : "没有进行中的任务") +
      (counts.settled > 0 ? `，已结束 ${counts.settled}` : "");
    clearBtn.style.display = counts.settled > 0 ? "" : "none";
    clearBtn.textContent = clearArmed ? "确认清空（删日志）" : "清空已结束";

    if (expandedId !== null && !jobs.some((job) => job.id === expandedId)) {
      expandedId = null;
      output = null;
      restartPolling();
    }
    if (stopState !== null) {
      const job = jobs.find((entry) => entry.id === stopState.id);
      if (!job || !isJobRunning(job)) stopState = null;
    }

    list.textContent = "";
    if (jobs.length === 0) {
      const seconds = api && api.foregroundSeconds ? api.foregroundSeconds() : 60;
      empty.textContent = `没有后台任务。命令在前台超过 ${seconds} 秒会自动转到这里。`;
      empty.style.display = "";
      return;
    }
    empty.style.display = "none";
    const live = jobs.filter((job) => isJobRunning(job));
    const settled = jobs.filter((job) => !isJobRunning(job));
    if (live.length > 0) {
      const section = el("li", "sc-jobs-section", "进行中");
      list.appendChild(section);
      for (const job of live) list.appendChild(rowOf(job, vm));
    }
    if (settled.length > 0) {
      const section = el("li", "sc-jobs-section", "已结束");
      list.appendChild(section);
      for (const job of settled) list.appendChild(rowOf(job, vm));
    }
  }

  return {
    el: root,
    update,
    setActive,
    focus,
    unmount() {
      if (timer) clearInterval(timer);
      if (pollTimer) clearInterval(pollTimer);
      timer = null;
      pollTimer = null;
    }
  };
}

module.exports = { createJobsPane };
