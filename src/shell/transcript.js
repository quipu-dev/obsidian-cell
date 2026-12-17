/**
 * 对话转录：把会话记录投影成 DOM（用户气泡、运行时通知、上下文块折叠、
 * 思考/工具折叠、markdown 助手气泡），以及流式期间的 live 区。
 * 只依赖注入的 ctx（obsidian / app / component），不 import host 或 stage。
 */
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
  target.textContent = "";
  try {
    void obsidian.MarkdownRenderer.render(app, markdown, target, "", component);
  } catch {
    target.textContent = markdown;
  }
}

function createTranscript({ obsidian, app, component, containerEl }) {
  let live = null;

  function scrollToBottom() {
    containerEl.scrollTop = containerEl.scrollHeight;
  }

  function renderLive(vm) {
    if (!(vm.running && vm.live)) {
      live = null;
      return;
    }
    const row = el("div", "sc-row sc-assistant sc-live");
    row.appendChild(el("div", "sc-live-head", "生成中…"));
    const think = el("pre", "sc-pre sc-live-thinking", vm.live.reasoning || "");
    think.style.display = vm.live.reasoning ? "" : "none";
    row.appendChild(think);
    const text = el("div", "sc-bubble sc-assistant-bubble sc-live-text", vm.live.text || "");
    row.appendChild(text);
    containerEl.appendChild(row);
    live = { row, think, text, head: row.querySelector(".sc-live-head") };
  }

  function render(vm) {
    containerEl.textContent = "";
    live = null;
    const toolResults = new Map();
    for (const record of vm.records) {
      if (record.t === "message/tool" && typeof record.toolCallId === "string") {
        toolResults.set(record.toolCallId, record);
      }
    }
    for (const record of vm.records) {
      if (record.t === "message/user") {
        const row = el("div", "sc-row sc-user");
        if (record.steer === true) {
          const pending = Array.isArray(vm.pendingSteerSeqs) && vm.pendingSteerSeqs.includes(record.seq);
          row.appendChild(el("div", "sc-steer-label", pending ? "插话 · 等待模型读到" : "插话"));
        }
        row.appendChild(el("div", "sc-bubble sc-user-bubble", record.text));
        containerEl.appendChild(row);
      } else if (record.t === "message/notice") {
        containerEl.appendChild(el("div", "sc-row sc-notice", record.text));
      } else if (record.t === "message/context") {
        const details = el("details", "sc-fold sc-context");
        details.appendChild(el("summary", "", record.name === "update" ? "上下文块已更新" : "上下文已装载"));
        details.appendChild(el("pre", "sc-pre", record.text));
        containerEl.appendChild(details);
      } else if (record.t === "message/assistant") {
        const row = el("div", "sc-row sc-assistant");
        if (record.reasoning) {
          const details = el("details", "sc-fold sc-thinking");
          details.appendChild(el("summary", "", "思考"));
          details.appendChild(el("pre", "sc-pre", record.reasoning));
          row.appendChild(details);
        }
        if (Array.isArray(record.toolCalls)) {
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
          renderMarkdown(obsidian, app, record.text, bubble, component);
          row.appendChild(bubble);
        }
        containerEl.appendChild(row);
      }
    }
    renderLive(vm);
    scrollToBottom();
  }

  /** 流式增量：有 live 区就追加文本，返回 false 表示需要整块重绘。 */
  function appendDelta(delta) {
    if (!live) return false;
    if (delta.type === "text") {
      live.text.textContent += delta.text;
    } else {
      live.think.style.display = "";
      live.think.textContent += delta.text;
    }
    scrollToBottom();
    return true;
  }

  return { render, appendDelta, scrollToBottom };
}

module.exports = { createTranscript, el };
