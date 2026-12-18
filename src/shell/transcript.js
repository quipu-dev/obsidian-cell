/**
 * 对话转录：把会话记录投影成 DOM（用户气泡、运行时通知、上下文块折叠、
 * 思考/工具折叠、markdown 助手气泡），以及流式期间的 live 区。
 * 记录形状与 node 宿主细胞一致：`{type, seq, time, data}`（见 src/host/session.js）。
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

const BLOCK_LABELS = {
  cell_identity: "细胞身份",
  project_instructions: "项目约定",
  tool_catalog: "工具目录",
  job: "后台任务"
};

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
      if (record.type === "tool/result" && record.data && typeof record.data.toolCallId === "string") {
        toolResults.set(record.data.toolCallId, record.data);
      }
    }
    /** 流式草稿：message/assistant 一到，它的 draft 就作废。 */
    const finished = new Set();
    for (const record of vm.records) {
      if (record.type === "message/assistant" && typeof record.data.draftId === "string") {
        finished.add(record.data.draftId);
      }
    }
    const drafts = new Map();
    let lastAnswer = "";
    for (const record of vm.records) {
      const data = record.data || {};
      if (record.type === "turn/start") {
        lastAnswer = "";
      } else if (record.type === "message/user") {
        const row = el("div", "sc-row sc-user");
        if (data.steer === true) {
          const pending = Array.isArray(vm.pendingSteerSeqs) && vm.pendingSteerSeqs.includes(record.seq);
          row.appendChild(el("div", "sc-steer-label", pending ? "插话 · 等待模型读到" : "插话"));
        }
        row.appendChild(el("div", "sc-bubble sc-user-bubble", data.text));
        containerEl.appendChild(row);
      } else if (record.type === "message/notice") {
        containerEl.appendChild(el("div", "sc-row sc-notice", data.text));
      } else if (record.type === "message/context") {
        const details = el("details", "sc-fold sc-context");
        const label = BLOCK_LABELS[data.block] || data.block || "上下文";
        const title = data.mode === "update" ? `${label}已更新` : `${label}已装载`;
        details.appendChild(el("summary", "", title));
        details.appendChild(el("pre", "sc-pre", data.text));
        containerEl.appendChild(details);
      } else if (record.type === "assistant/partial") {
        const key = typeof data.draftId === "string" ? data.draftId : "";
        if (key === "" || finished.has(key)) continue;
        const text = typeof data.text === "string" ? data.text : "";
        const thinking = typeof data.thinking === "string" ? data.thinking : "";
        let draft = drafts.get(key);
        if (draft === undefined) {
          const row = el("div", "sc-row sc-assistant");
          let thinkEl = null;
          if (thinking !== "") {
            thinkEl = el("details", "sc-fold sc-thinking");
            thinkEl.appendChild(el("summary", "", "思考"));
            thinkEl.appendChild(el("pre", "sc-pre", thinking));
            row.appendChild(thinkEl);
          }
          const bubble = el("div", "sc-bubble sc-assistant-bubble", text);
          row.appendChild(bubble);
          containerEl.appendChild(row);
          draft = { row, thinkEl, bubble, text, thinking };
          drafts.set(key, draft);
          continue;
        }
        if (thinking !== "") {
          if (draft.thinkEl === null) {
            draft.thinkEl = el("details", "sc-fold sc-thinking");
            draft.thinkEl.appendChild(el("summary", "", "思考"));
            draft.thinkEl.appendChild(el("pre", "sc-pre", ""));
            draft.row.insertBefore(draft.thinkEl, draft.bubble);
          }
          draft.thinking += thinking;
          draft.thinkEl.querySelector("pre").textContent = draft.thinking;
        }
        draft.text += text;
        draft.bubble.textContent = draft.text;
      } else if (record.type === "message/assistant") {
        if (typeof data.draftId === "string" && drafts.has(data.draftId)) {
          drafts.get(data.draftId).row.remove();
          drafts.delete(data.draftId);
        }
        const row = el("div", "sc-row sc-assistant");
        if (data.reasoning) {
          const details = el("details", "sc-fold sc-thinking");
          details.appendChild(el("summary", "", "思考"));
          details.appendChild(el("pre", "sc-pre", data.reasoning));
          row.appendChild(details);
        }
        if (Array.isArray(data.toolCalls)) {
          for (const call of data.toolCalls) {
            const result = toolResults.get(call.id);
            const details = el(
              "details",
              "sc-fold sc-tool" + (result && result.ok === false ? " sc-tool-error" : "")
            );
            const status = result ? (result.ok === false ? "失败" : "完成") : "未配对";
            details.appendChild(el("summary", "", `工具 ${call.name} · ${status}`));
            details.appendChild(
              el("pre", "sc-pre", `参数\n${prettyArgs(call.arguments)}\n\n结果\n${result ? result.preview : "（没有结果记录）"}`)
            );
            row.appendChild(details);
          }
        }
        if (data.text && data.text.trim() !== "") {
          const bubble = el("div", "sc-bubble sc-assistant-bubble");
          renderMarkdown(obsidian, app, data.text, bubble, component);
          row.appendChild(bubble);
          lastAnswer = data.text;
        }
        containerEl.appendChild(row);
      } else if (record.type === "turn/assistant") {
        if (data.text && data.text !== lastAnswer) {
          const row = el("div", "sc-row sc-assistant");
          const bubble = el("div", "sc-bubble sc-assistant-bubble");
          renderMarkdown(obsidian, app, data.text, bubble, component);
          row.appendChild(bubble);
          containerEl.appendChild(row);
          lastAnswer = data.text;
        }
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
