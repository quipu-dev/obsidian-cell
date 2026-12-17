/**
 * 面板界面：纯 DOM + Obsidian 自带的 MarkdownRenderer，不引前端框架、不打包。
 * 所有内容都从 cell.viewModel() 与会话记录重建；流式时只往 live 气泡追加文本。
 */
const fs = require("fs");
const path = require("path");

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function prettyArgs(args) {
  try {
    return JSON.stringify(args ?? {}, null, 2);
  } catch {
    return String(args);
  }
}

function renderMarkdown(obsidian, app, markdown, target, component) {
  target.empty ? target.empty() : (target.textContent = "");
  try {
    void obsidian.MarkdownRenderer.render(app, markdown, target, "", component);
  } catch {
    target.textContent = markdown;
  }
}

/**
 * 把 cell 挂进 containerEl。返回 dispose 函数（解订阅、清空容器）。
 * 热替换后适配层会用新 cell 重新调一次 mount。
 */
function mount({ cell, containerEl, view, obsidian, app }) {
  containerEl.empty();
  containerEl.addClass("softlet-cell-root");

  // 把 styles.css 注进来：改样式后 apply 或重挂即可生效，不依赖 Obsidian 缓存外部样式文件。
  try {
    const cssPath = path.join(cell.cellDir, "styles.css");
    const css = fs.readFileSync(cssPath, "utf8");
    const style = document.createElement("style");
    style.dataset.softletCell = cell.env.pluginId;
    style.textContent = css;
    containerEl.appendChild(style);
  } catch {
    // 没有 styles.css 也能用
  }

  const layout = el("div", "sc-layout");
  containerEl.appendChild(layout);

  const header = el("div", "sc-header");
  layout.appendChild(header);

  const title = el("div", "sc-title");
  header.appendChild(title);

  const meta = el("div", "sc-meta");
  header.appendChild(meta);

  const bar = el("div", "sc-bar");
  layout.appendChild(bar);

  const sessionSelect = el("select", "sc-session");
  bar.appendChild(sessionSelect);
  const newButton = el("button", "sc-btn", "新建会话");
  newButton.type = "button";
  bar.appendChild(newButton);
  const clearButton = el("button", "sc-btn sc-danger", "清空记忆");
  clearButton.type = "button";
  bar.appendChild(clearButton);

  const banner = el("div", "sc-banner");
  banner.style.display = "none";
  layout.appendChild(banner);

  const scroller = el("div", "sc-messages");
  layout.appendChild(scroller);

  const composer = el("div", "sc-composer");
  layout.appendChild(composer);
  const textarea = el("textarea", "sc-input");
  textarea.rows = 3;
  textarea.placeholder = "说一句话（Enter 发送，Shift+Enter 换行）";
  composer.appendChild(textarea);
  const sendButton = el("button", "sc-btn sc-send", "发送");
  sendButton.type = "button";
  composer.appendChild(sendButton);
  const stopButton = el("button", "sc-btn sc-stop", "停止");
  stopButton.type = "button";
  stopButton.style.display = "none";
  composer.appendChild(stopButton);

  let liveEls = null;

  function scrollToBottom() {
    scroller.scrollTop = scroller.scrollHeight;
  }

  function renderHeader(vm) {
    title.textContent = `${cell.env.name} · ${cell.env.pluginId}`;
    const profile = vm.profile;
    const parts = [];
    parts.push(vm.profileError ? `模型配置错误：${vm.profileError}` : `模型 ${profile.provider} / ${profile.model}`);
    parts.push(`会话 ${vm.sessionId}`);
    parts.push(`工具 ${vm.tools.join(", ")}`);
    meta.textContent = parts.join(" · ");

    if (vm.profileError || vm.credentialStatus !== "configured") {
      banner.style.display = "";
      banner.textContent = vm.profileError || vm.credentialMessage || "缺少模型密钥";
    } else {
      banner.style.display = "none";
      banner.textContent = "";
    }
  }

  function renderSessions(vm) {
    sessionSelect.textContent = "";
    for (const entry of vm.sessions) {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = `${entry.title}（${entry.id}）`;
      if (entry.id === vm.sessionId) option.selected = true;
      sessionSelect.appendChild(option);
    }
  }

  function buildToolMap(records) {
    const results = new Map();
    for (const record of records) {
      if (record.t === "message/tool" && typeof record.toolCallId === "string") results.set(record.toolCallId, record);
    }
    return results;
  }

  function renderRecords(vm) {
    scroller.textContent = "";
    const toolResults = buildToolMap(vm.records);
    for (const record of vm.records) {
      if (record.t === "message/user") {
        const row = el("div", "sc-row sc-user");
        const bubble = el("div", "sc-bubble sc-user-bubble");
        bubble.textContent = record.text;
        row.appendChild(bubble);
        scroller.appendChild(row);
      } else if (record.t === "message/notice") {
        const row = el("div", "sc-row sc-notice");
        row.textContent = record.text;
        scroller.appendChild(row);
      } else if (record.t === "message/context") {
        const details = el("details", "sc-fold sc-context");
        const summary = el("summary", "", record.name === "update" ? "上下文块已更新" : "上下文已装载");
        details.appendChild(summary);
        const body = el("pre", "sc-pre", record.text);
        details.appendChild(body);
        scroller.appendChild(details);
      } else if (record.t === "message/assistant") {
        const row = el("div", "sc-row sc-assistant");
        if (record.reasoning) {
          const details = el("details", "sc-fold sc-thinking");
          details.appendChild(el("summary", "", "思考"));
          details.appendChild(el("pre", "sc-pre", record.reasoning));
          row.appendChild(details);
        }
        if (Array.isArray(record.toolCalls) && record.toolCalls.length > 0) {
          for (const call of record.toolCalls) {
            const result = toolResults.get(call.id);
            const details = el("details", "sc-fold sc-tool" + (result && result.isError ? " sc-tool-error" : ""));
            const status = result ? (result.isError ? "失败" : "完成") : "未配对";
            details.appendChild(el("summary", "", `工具 ${call.name} · ${status}`));
            details.appendChild(el("pre", "sc-pre", `参数\n${prettyArgs(call.arguments)}\n\n结果\n${result ? result.text : "（没有结果记录）"}`));
            row.appendChild(details);
          }
        }
        if (record.text && record.text.trim() !== "") {
          const bubble = el("div", "sc-bubble sc-assistant-bubble");
          renderMarkdown(obsidian, app, record.text, bubble, view);
          row.appendChild(bubble);
        }
        scroller.appendChild(row);
      }
      // turn/request / turn/* / context/digest 等记录不直接显示
    }

    if (vm.running && vm.live) {
      const row = el("div", "sc-row sc-assistant sc-live");
      const head = el("div", "sc-live-head", "生成中…");
      row.appendChild(head);
      const think = el("pre", "sc-pre sc-live-thinking");
      think.textContent = vm.live.reasoning || "";
      think.style.display = vm.live.reasoning ? "" : "none";
      row.appendChild(think);
      const text = el("div", "sc-bubble sc-assistant-bubble sc-live-text");
      text.textContent = vm.live.text || "";
      row.appendChild(text);
      scroller.appendChild(row);
      liveEls = { row, think, text, head };
    } else {
      liveEls = null;
    }
    scrollToBottom();
  }

  function render() {
    const vm = cell.viewModel();
    renderHeader(vm);
    renderSessions(vm);
    renderRecords(vm);
    sendButton.disabled = vm.running;
    stopButton.style.display = vm.running ? "" : "none";
    textarea.disabled = vm.running;
  }

  function onKeydown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  }

  async function send() {
    const text = textarea.value;
    if (text.trim() === "") return;
    textarea.value = "";
    const result = await cell.sendUser(text);
    if (!result.ok) {
      // 运行中被拒：把内容放回去，不要丢
      textarea.value = `${text}`;
    }
  }

  newButton.addEventListener("click", () => {
    if (!cell.newSession()) new obsidian.Notice("回合运行中，先停止或等它结束");
  });
  clearButton.addEventListener("click", () => {
    if (!cell.clearMemory()) new obsidian.Notice("回合运行中，先停止或等它结束");
    else new obsidian.Notice("记忆已清空");
  });
  sendButton.addEventListener("click", () => void send());
  stopButton.addEventListener("click", () => cell.stop());
  textarea.addEventListener("keydown", onKeydown);
  sessionSelect.addEventListener("change", () => {
    if (!cell.selectSession(sessionSelect.value)) new obsidian.Notice("切换失败（回合运行中或会话不存在）");
  });

  const unsubscribe = cell.subscribe((event) => {
    if (event.type === "delta") {
      if (!liveEls) {
        render();
        return;
      }
      if (event.delta.type === "text") {
        liveEls.text.textContent += event.delta.text;
      } else {
        liveEls.think.style.display = "";
        liveEls.think.textContent += event.delta.text;
      }
      scrollToBottom();
      return;
    }
    if (event.type === "turn" && event.running && event.live && liveEls) {
      liveEls.head.textContent = "生成中…";
      return;
    }
    render();
  });

  render();

  return () => {
    unsubscribe();
    containerEl.empty();
  };
}

module.exports = { mount };
