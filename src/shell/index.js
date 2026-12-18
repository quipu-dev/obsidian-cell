/**
 * harness 外壳：对话面板的骨架与全部 harness 内容（对话/会话/任务/设置、状态、banner）。
 *
 * 只通过注入的 ctx 访问宿主：不 import stage，不 import host 内部模块；
 * 样式只消费 tokens.css 的 --cell-* 变量。
 */
const { el, createTranscript } = require("./transcript.js");
const { createSessionsPane } = require("./sessions.js");
const { createJobsPane } = require("./jobs-pane.js");
const { createSettingsPane } = require("./settings.js");
const { usageTotals, contextUsage, cacheHitRate, formatTokens, formatExact } = require("./usage.js");

const STORAGE = { tab: "cell.tab" };

function readTab() {
  try {
    const value = sessionStorage.getItem(STORAGE.tab);
    return ["chat", "sessions", "jobs", "settings"].includes(value) ? value : "chat";
  } catch {
    return "chat";
  }
}

function writeTab(value) {
  try {
    sessionStorage.setItem(STORAGE.tab, value);
  } catch {
    // ignore
  }
}

/** 草稿按会话分开关：切换会话时不把上一段草稿带过去。 */
function draftKey(sessionId) {
  return `cell.draft.${sessionId}`;
}

function readDraft(sessionId) {
  try {
    return sessionStorage.getItem(draftKey(sessionId)) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(sessionId, value) {
  try {
    if (value === "") sessionStorage.removeItem(draftKey(sessionId));
    else sessionStorage.setItem(draftKey(sessionId), value);
  } catch {
    // ignore
  }
}

function mountShell(ctx) {
  const { obsidian, app, view, containerEl } = ctx;
  ctx.loadCss("src/tokens.css");
  ctx.loadCss("src/shell/shell.css");
  containerEl.empty();
  containerEl.addClass("softlet-cell-root");

  const root = el("div", "sc-layout");
  containerEl.appendChild(root);

  const header = el("div", "sc-header");
  const titleEl = el("div", "sc-title");
  const metaEl = el("div", "sc-meta");
  header.appendChild(titleEl);
  header.appendChild(metaEl);
  root.appendChild(header);

  const tabBar = el("div", "sc-tabs");
  tabBar.setAttribute("role", "tablist");
  tabBar.setAttribute("aria-label", "面板页面");
  root.appendChild(tabBar);
  const tabs = {};
  const jobsBadge = el("span", "sc-tab-count");
  jobsBadge.style.display = "none";
  for (const [key, label] of [["chat", "对话"], ["sessions", "会话"], ["jobs", "任务"], ["settings", "设置"]]) {
    const button = el("button", "sc-tab", label);
    button.type = "button";
    button.setAttribute("role", "tab");
    if (key === "jobs") button.appendChild(jobsBadge);
    button.addEventListener("click", () => {
      setActiveTab(key);
    });
    tabBar.appendChild(button);
    tabs[key] = button;
  }

  const banner = el("div", "sc-banner");
  banner.style.display = "none";
  root.appendChild(banner);

  const chatPane = el("div", "sc-pane sc-chat");
  root.appendChild(chatPane);
  const transcriptWrap = el("div", "sc-transcript-wrap");
  chatPane.appendChild(transcriptWrap);
  const transcriptEl = el("div", "sc-transcript");
  transcriptEl.tabIndex = 0;
  transcriptWrap.appendChild(transcriptEl);
  const transcript = createTranscript({
    obsidian,
    app,
    component: view,
    containerEl: transcriptEl,
    // 折叠状态写在 sessionStorage 里；点击头部后要重绘本区，否则展开/收起看起来没反应。
    // 折叠会改变内容高度，但不是新消息：不自动滚动、不点亮「新内容」，只把滚动位置还回去。
    onFoldChange: () => {
      const vm = ctx.viewModel();
      if (!vm) return;
      const top = transcriptEl.scrollTop;
      transcript.render(vm, { preserve: true });
      transcriptEl.scrollTop = top;
    },
    attachmentUrl: (id) => (ctx.attachmentUrl ? ctx.attachmentUrl(id) : "")
  });

  const composer = el("div", "sc-composer");
  chatPane.appendChild(composer);
  // 待发送的图片（已准入的附件引用）：缩略图条在输入框上方。
  const attachStrip = el("div", "sc-composer-attachments");
  attachStrip.style.display = "none";
  chatPane.appendChild(attachStrip);
  let pendingImages = [];
  let attaching = false;
  let attachError = "";
  const textarea = el("textarea", "sc-input");
  textarea.rows = 3;
  textarea.placeholder = "说说要改什么；Enter 发送，Shift+Enter 换行";
  textarea.setAttribute("aria-label", "消息输入");
  let draftSessionId = null;
  function syncDraft(vm) {
    const id = vm.sessionId;
    if (id === draftSessionId) return;
    if (draftSessionId !== null) writeDraft(draftSessionId, textarea.value);
    draftSessionId = id;
    textarea.value = readDraft(id);
    autoGrow();
  }
  function saveDraft(value) {
    if (draftSessionId !== null) writeDraft(draftSessionId, value);
    if (view) view.__softletDraft = value;
  }
  textarea.addEventListener("input", () => {
    saveDraft(textarea.value);
    autoGrow();
  });
  composer.appendChild(textarea);
  const actions = el("div", "sc-composer-actions");
  composer.appendChild(actions);
  const sendButton = el("button", "sc-btn sc-send", "发送");
  sendButton.type = "button";
  actions.appendChild(sendButton);
  const stopButton = el("button", "sc-btn sc-stop", "停止");
  stopButton.type = "button";
  stopButton.style.display = "none";
  actions.appendChild(stopButton);
  const continueButton = el("button", "sc-btn sc-continue", "继续");
  continueButton.type = "button";
  continueButton.style.display = "none";
  actions.appendChild(continueButton);

  const sessionsPane = createSessionsPane({ ctx });
  root.appendChild(sessionsPane.el);
  const jobsPane = createJobsPane({ ctx });
  root.appendChild(jobsPane.el);
  const settingsPane = createSettingsPane({ ctx });
  root.appendChild(settingsPane.el);

  // 底栏：用量（上下文占用 / 缓存命中 / 会话累计），点击展开明细。
  const usageBar = el("footer", "sc-usage");
  root.appendChild(usageBar);
  let usageOpen = false;

  function renderUsage(vm) {
    usageBar.textContent = "";
    const totals = usageTotals(vm.records || []);
    if (totals.calls === 0) {
      usageBar.style.display = "none";
      return;
    }
    usageBar.style.display = "";
    const page = el("div", "sc-usage-pop");
    page.style.display = usageOpen ? "" : "none";
    if (usageOpen) {
      const table = el("dl", "sc-usage-kv");
      const add = (k, v) => {
        table.appendChild(el("dt", "", k));
        table.appendChild(el("dd", "", v));
      };
      add("会话用量", formatExact(totals.total));
      add("未缓存输入", totals.cachedCalls === 0 ? "未报告" : formatExact(totals.uncached));
      add("缓存命中读取", totals.cachedCalls === 0 ? "未报告" : formatExact(totals.cacheRead));
      if (totals.cacheWrite > 0) add("缓存写入", formatExact(totals.cacheWrite));
      add("输出", formatExact(totals.output) + (totals.reasoning > 0 ? `（含思考 ${formatExact(totals.reasoning)}）` : ""));
      add("模型调用", `${formatExact(totals.calls)} 次`);
      usageBar.appendChild(page);
      page.appendChild(table);
    } else {
      usageBar.appendChild(page);
    }
    const button = el("button", "sc-usage-row");
    button.type = "button";
    button.setAttribute("aria-expanded", usageOpen ? "true" : "false");
    button.setAttribute("aria-label", "展开用量明细");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      usageOpen = !usageOpen;
      renderUsage(ctx.viewModel());
    });
    const context = contextUsage(vm.records || [], vm.contextWindow);
    const contextText = context === undefined ? "—" : context.percent === undefined ? formatTokens(context.used) : `${context.percent}%`;
    const contextHint = context === undefined
      ? "还没有用量数据"
      : context.window === undefined
        ? `上一次请求 ${formatExact(context.used)} tokens（未声明上下文窗口）`
        : `上一次请求 ${formatExact(context.used)} / ${formatExact(context.window)} tokens`;
    const c1 = el("span", "sc-usage-cell", contextText);
    c1.title = contextHint;
    if (context && context.percent !== undefined && context.percent >= 85) c1.dataset.tone = "warn";
    button.appendChild(c1);
    const hit = cacheHitRate(totals);
    if (hit !== undefined) {
      const c2 = el("span", "sc-usage-cell", `缓存 ${hit}%`);
      c2.title = "缓存命中率：命中读取 / 全部输入";
      button.appendChild(c2);
    }
    const c3 = el("span", "sc-usage-cell", `累计 ${formatTokens(totals.total)}`);
    c3.title = "会话用量：全部输入 + 输出";
    button.appendChild(c3);
    usageBar.appendChild(button);
  }
  // 点击底栏以外收起明细
  document.addEventListener("click", (event) => {
    if (!usageOpen) return;
    const target = event.target;
    if (target && target.closest && target.closest(".sc-usage")) return;
    usageOpen = false;
    if (ctx.viewModel) renderUsage(ctx.viewModel());
  });

  let activeTab = readTab();
  function setActiveTab(key) {
    activeTab = key;
    writeTab(key);
    render();
    if (key === "chat") autoGrow();
  }

  function renderAttachments() {
    attachStrip.textContent = "";
    const hasSomething = pendingImages.length > 0 || attaching || attachError !== "";
    attachStrip.style.display = hasSomething ? "" : "none";
    for (const ref of pendingImages) {
      const item = el("span", "sc-attach-item");
      const url = ctx.attachmentUrl ? ctx.attachmentUrl(ref.id) : "";
      if (url !== "") {
        const img = el("img", "sc-attach-image");
        img.src = url;
        img.alt = ref.name || "待发送的图片";
        item.appendChild(img);
      } else {
        item.appendChild(el("span", "sc-muted", ref.name || ref.id));
      }
      const remove = el("button", "sc-attach-remove", "×");
      remove.type = "button";
      remove.title = "移除这张图片";
      remove.setAttribute("aria-label", "移除这张图片");
      remove.addEventListener("click", () => {
        pendingImages = pendingImages.filter((entry) => entry !== ref);
        renderAttachments();
      });
      item.appendChild(remove);
      attachStrip.appendChild(item);
    }
    if (attaching) attachStrip.appendChild(el("span", "sc-muted", "正在保存图片…"));
    if (attachError !== "") attachStrip.appendChild(el("span", "sc-muted sc-warn", `图片失败：${attachError}`));
  }

  function bytesOf(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const result = reader.result;
          if (typeof result === "string") {
            const base64 = result.includes(",") ? result.slice(result.indexOf(",") + 1) : result;
            resolve(base64);
          } else {
            resolve("");
          }
        } catch (error) {
          reject(error);
        }
      };
      reader.onerror = () => reject(reader.error || new Error("读文件失败"));
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(files) {
    const pictures = files.filter((file) => file && typeof file.type === "string" && file.type.startsWith("image/"));
    if (pictures.length === 0) return;
    attaching = true;
    attachError = "";
    renderAttachments();
    try {
      for (const file of pictures) {
        const base64 = await bytesOf(file);
        if (!ctx.admitAttachment) {
          attachError = "当前宿主不支持图片附件";
          break;
        }
        const result = ctx.admitAttachment(base64, file.name);
        if (!result || result.ok === false) {
          attachError = (result && result.error) || "准入失败";
          continue;
        }
        pendingImages = [...pendingImages, result.ref];
        renderAttachments();
      }
    } catch (error) {
      attachError = String((error && error.message) || error);
    } finally {
      attaching = false;
      renderAttachments();
    }
  }

  function autoGrow() {
    // 面板隐藏时（display:none）scrollHeight 读出来是 0：保留 CSS 的 min-height，等可见后再量。
    if (textarea.scrollHeight === 0) {
      textarea.style.height = "";
      textarea.style.overflowY = "hidden";
      return;
    }
    const limit = Math.max(72, Math.min(200, Math.round(window.innerHeight * 0.28)));
    textarea.style.height = "auto";
    const next = Math.min(textarea.scrollHeight, limit);
    textarea.style.height = `${next}px`;
    textarea.style.overflowY = textarea.scrollHeight > limit ? "auto" : "hidden";
  }

  async function send() {
    const text = textarea.value;
    if (attaching) return;
    const images = pendingImages;
    if (text.trim() === "" && images.length === 0) return;
    const vm = ctx.viewModel();
    const running = !!(vm && vm.running);
    textarea.value = "";
    pendingImages = [];
    attachError = "";
    renderAttachments();
    saveDraft("");
    autoGrow();
    const result = running
      ? ctx.steer(text, images.length === 0 ? undefined : images)
      : await ctx.sendUser(text, images.length === 0 ? undefined : images);
    if (!result || result.ok === false) {
      textarea.value = text;
      if (images.length > 0) pendingImages = images;
      renderAttachments();
      saveDraft(text);
      ctx.notice((result && result.error) || "发送失败");
      autoGrow();
    }
  }

  function onKeydown(event) {
    // IME 组合输入期间的 Enter 是选字，不是发送
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }
  sendButton.addEventListener("click", () => void send());
  stopButton.addEventListener("click", () => ctx.stop());
  continueButton.addEventListener("click", () => {
    if (!ctx.continueTurn()) ctx.notice("现在没有可继续的回合");
  });
  textarea.addEventListener("keydown", onKeydown);
  textarea.addEventListener("paste", (event) => {
    const files = event.clipboardData && event.clipboardData.files ? [...event.clipboardData.files] : [];
    const pictures = files.filter((file) => file && file.type.startsWith("image/"));
    if (pictures.length === 0) return;
    event.preventDefault();
    void addFiles(pictures);
  });
  chatPane.addEventListener("dragover", (event) => {
    if (event.dataTransfer && event.dataTransfer.types && [...event.dataTransfer.types].includes("Files")) {
      event.preventDefault();
    }
  });
  chatPane.addEventListener("drop", (event) => {
    const files = event.dataTransfer && event.dataTransfer.files ? [...event.dataTransfer.files] : [];
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  });

  function render() {
    const vm = ctx.viewModel();
    if (!vm) {
      root.querySelectorAll(".sc-pane, .sc-transcript").forEach((node) => (node.style.display = "none"));
      metaEl.textContent = "cell 尚未加载";
      return;
    }
    titleEl.textContent = vm.env.name;
    const profile = vm.profile;
    metaEl.textContent = [
      vm.profileError ? `模型配置错误：${vm.profileError}` : `${profile.provider} / ${profile.model}`,
      `工具 ${vm.tools.length} 个`
    ].join(" · ");
    metaEl.title = `会话 ${vm.sessionId}`;

    if (vm.profileError || vm.credentialStatus !== "configured") {
      banner.style.display = "";
      banner.textContent = vm.profileError || vm.credentialMessage || "缺少模型密钥";
    } else {
      banner.style.display = "none";
      banner.textContent = "";
    }

    for (const [key, button] of Object.entries(tabs)) {
      const active = key === activeTab;
      button.classList.toggle("sc-tab-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    // 任务 tab 计数：只在有运行中的任务时出现，只表达有无/数量
    const jobs = ctx.jobs && ctx.jobs.list ? ctx.jobs.list() : [];
    const runningJobs = jobs.filter((job) => job.status === "running" || job.status === "stopping").length;
    if (runningJobs > 0) {
      jobsBadge.style.display = "";
      jobsBadge.textContent = runningJobs > 9 ? "9+" : String(runningJobs);
      tabs.jobs.setAttribute("aria-label", `后台任务，${runningJobs} 个进行中`);
    } else {
      jobsBadge.style.display = "none";
      tabs.jobs.removeAttribute("aria-label");
    }

    chatPane.style.display = activeTab === "chat" ? "" : "none";
    sessionsPane.el.style.display = activeTab === "sessions" ? "" : "none";
    jobsPane.el.style.display = activeTab === "jobs" ? "" : "none";
    settingsPane.el.style.display = activeTab === "settings" ? "" : "none";

    if (activeTab === "chat") autoGrow();
    syncDraft(vm);
    transcript.render(vm);
    sessionsPane.update(vm);
    jobsPane.setActive(activeTab === "jobs");
    jobsPane.update(vm);
    settingsPane.update(vm);
    renderUsage(vm);

    sendButton.disabled = attaching;
    sendButton.textContent = vm.running ? "插话" : "发送";
    textarea.placeholder = vm.running
      ? "正在运行；发送会作为插话，排在模型下一次请求前"
      : "说说要改什么；Enter 发送，Shift+Enter 换行";
    textarea.setAttribute("aria-label", vm.running ? "插话（回合进行中）" : "消息输入");
    stopButton.style.display = vm.running ? "" : "none";
    continueButton.style.display = vm.canContinue && !vm.running ? "" : "none";
  }

  // 任务名册变动（有任务结束）：刷新计数与任务 tab。
  let jobsUnsub = null;
  if (ctx.jobs && typeof ctx.jobs.subscribe === "function") {
    jobsUnsub = ctx.jobs.subscribe(() => {
      if (ctx.viewModel) render();
    });
  }

  const unsubscribe = ctx.subscribe((event) => {
    if (event && event.type === "delta") {
      if (transcript.appendDelta(event.delta)) return;
      render();
      return;
    }
    // 工具调用进行中/结束：只刷新转录，不重绘设置与任务面板（避免打断列表滚动/展开状态）
    if (event && event.type === "tool") {
      const vm = ctx.viewModel();
      if (vm) transcript.render(vm);
      return;
    }
    if (event && event.type === "jobs") {
      render();
      return;
    }
    render();
  });
  autoGrow();
  render();

  return {
    unmount() {
      unsubscribe();
      if (typeof jobsUnsub === "function") jobsUnsub();
      transcript.unmount();
      jobsPane.unmount();
      containerEl.empty();
    }
  };
}

module.exports = { mountShell };
