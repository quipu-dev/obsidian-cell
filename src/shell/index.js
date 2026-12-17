/**
 * harness 外壳：对话面板的骨架与全部 harness 内容（对话/会话/设置、状态、banner）。
 *
 * 只通过注入的 ctx 访问宿主：不 import stage，不 import host 内部模块；
 * 样式只消费 tokens.css 的 --cell-* 变量。
 */
const { el, createTranscript } = require("./transcript.js");
const { createSessionsPane } = require("./sessions.js");
const { createSettingsPane } = require("./settings.js");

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
  root.appendChild(tabBar);
  const tabs = {};
  for (const [key, label] of [["chat", "对话"], ["sessions", "会话"], ["settings", "设置"]]) {
    const button = el("button", "sc-tab", label);
    button.type = "button";
    button.addEventListener("click", () => {
      activeTab = key;
      render();
    });
    tabBar.appendChild(button);
    tabs[key] = button;
  }

  const banner = el("div", "sc-banner");
  banner.style.display = "none";
  root.appendChild(banner);

  const chatPane = el("div", "sc-pane sc-chat");
  root.appendChild(chatPane);
  const transcriptEl = el("div", "sc-transcript");
  chatPane.appendChild(transcriptEl);
  const transcript = createTranscript({ obsidian, app, component: view, containerEl: transcriptEl });

  const composer = el("div", "sc-composer");
  chatPane.appendChild(composer);
  const textarea = el("textarea", "sc-input");
  textarea.rows = 3;
  textarea.placeholder = "说一句话（Enter 发送，Shift+Enter 换行）";
  if (view && typeof view.__softletDraft === "string") textarea.value = view.__softletDraft;
  textarea.addEventListener("input", () => {
    if (view) view.__softletDraft = textarea.value;
  });
  composer.appendChild(textarea);
  const sendButton = el("button", "sc-btn sc-send", "发送");
  sendButton.type = "button";
  composer.appendChild(sendButton);
  const stopButton = el("button", "sc-btn sc-stop", "停止");
  stopButton.type = "button";
  stopButton.style.display = "none";
  composer.appendChild(stopButton);
  const continueButton = el("button", "sc-btn sc-continue", "继续");
  continueButton.type = "button";
  continueButton.style.display = "none";
  composer.appendChild(continueButton);

  const sessionsPane = createSessionsPane({ ctx });
  root.appendChild(sessionsPane.el);
  const settingsPane = createSettingsPane({ ctx });
  root.appendChild(settingsPane.el);

  let activeTab = "chat";

  async function send() {
    const text = textarea.value;
    if (text.trim() === "") return;
    const vm = ctx.viewModel();
    const running = !!(vm && vm.running);
    textarea.value = "";
    if (view) view.__softletDraft = "";
    const result = running ? ctx.steer(text) : await ctx.sendUser(text);
    if (!result.ok) {
      textarea.value = text;
      if (view) view.__softletDraft = text;
      ctx.notice(result.error || "发送失败");
    }
  }

  function onKeydown(event) {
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

  function render() {
    const vm = ctx.viewModel();
    if (!vm) {
      root.querySelectorAll(".sc-pane, .sc-transcript").forEach((node) => (node.style.display = "none"));
      metaEl.textContent = "cell 尚未加载";
      return;
    }
    titleEl.textContent = `${vm.env.name} · ${vm.env.pluginId}`;
    const profile = vm.profile;
    metaEl.textContent = [
      vm.profileError ? `模型配置错误：${vm.profileError}` : `模型 ${profile.provider} / ${profile.model}`,
      `会话 ${vm.sessionId}`,
      `工具 ${vm.tools.join(", ")}`
    ].join(" · ");

    if (vm.profileError || vm.credentialStatus !== "configured") {
      banner.style.display = "";
      banner.textContent = vm.profileError || vm.credentialMessage || "缺少模型密钥";
    } else {
      banner.style.display = "none";
      banner.textContent = "";
    }

    for (const [key, button] of Object.entries(tabs)) {
      button.classList.toggle("sc-tab-active", key === activeTab);
    }
    chatPane.style.display = activeTab === "chat" ? "" : "none";
    sessionsPane.el.style.display = activeTab === "sessions" ? "" : "none";
    settingsPane.el.style.display = activeTab === "settings" ? "" : "none";

    transcript.render(vm);
    sessionsPane.update(vm);
    settingsPane.update(vm);
    sendButton.disabled = false;
    sendButton.textContent = vm.running ? "插话" : "发送";
    textarea.placeholder = vm.running
      ? "插话（回合运行中，Enter 发送；下一轮请求送达）"
      : "说一句话（Enter 发送，Shift+Enter 换行）";
    stopButton.style.display = vm.running ? "" : "none";
    continueButton.style.display = vm.canContinue && !vm.running ? "" : "none";
  }

  const unsubscribe = ctx.subscribe((event) => {
    if (event.type === "delta") {
      if (!transcript.appendDelta(event.delta)) render();
      return;
    }
    if (event.type === "turn" && event.running && event.live) {
      render();
      return;
    }
    render();
  });

  render();

  return {
    unmount() {
      unsubscribe();
      containerEl.empty();
    }
  };
}

module.exports = { mountShell };
