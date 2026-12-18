/**
 * 对话转录：把会话记录投影成 DOM（回合、过程块、气泡、上下文块折叠、思考/工具折叠、
 * markdown 助手气泡），流式期间维护 live 区。
 *
 * 渲染是增量的：每条可见项有稳定的 key 与内容签名，签名没变就复用原 DOM 节点——
 * 这样折叠状态、滚动位置、已渲染的 markdown 都不会在每次事件时被重建。
 * 只依赖注入的 ctx（obsidian / app / component），不 import host 或 stage。
 */
const turns = require("./turns.js");
const { toolViewOf } = require("./tool-view.js");

const GLYPH = { running: "◌", ok: "✓", failed: "✗" };
const TURN_GLYPH = {
  running: GLYPH.running,
  pending: GLYPH.running,
  stopped: GLYPH.failed,
  failed: GLYPH.failed,
  done: GLYPH.ok
};

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 深度优先找第一个带指定 class 的节点（不依赖真实 DOM 的 querySelector，测试 stub 也能用）。 */
function findByClass(node, cls) {
  if (!node) return null;
  if (typeof node.className === "string" && node.className.split(/\s+/).includes(cls)) return node;
  for (const child of node.children || []) {
    const found = findByClass(child, cls);
    if (found) return found;
  }
  return null;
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

function formatTime(ts) {
  const value = Date.parse(ts);
  if (!Number.isFinite(value)) return "";
  const date = new Date(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true, () => false);
    }
  } catch {
    // ignore
  }
  return Promise.resolve(false);
}

function createTranscript({ obsidian, app, component, containerEl, onFoldChange, attachmentUrl }) {
  const foldStore = new Map();
  let live = null;
  let lastVm = null;
  let lastLiveText = "";
  let lastLiveReasoning = "";
  /** 读者停在底部时新内容才跟随；滚动后更新。 */
  let stick = true;
  let unseen = false;
  const pool = new Map();
  let clockTimer = null;
  let clockNode = null;

  // 浮在右下角的"新内容 ↓"按钮，挂在滚动容器父节点上。
  const jumpHost = containerEl.parentElement || containerEl;
  const jump = el("button", "sc-jump", "新内容 ↓");
  jump.type = "button";
  jump.style.display = "none";
  jump.addEventListener("click", () => {
    stick = true;
    setUnseen(false);
    scrollToBottom();
  });
  jumpHost.appendChild(jump);

  function setUnseen(value) {
    if (unseen === value) return;
    unseen = value;
    jump.style.display = unseen ? "" : "none";
  }

  function scrollToBottom() {
    containerEl.scrollTop = containerEl.scrollHeight;
  }

  containerEl.addEventListener("scroll", () => {
    const remaining = containerEl.scrollHeight - containerEl.scrollTop - containerEl.clientHeight;
    const near = remaining < 24;
    stick = near;
    if (near) setUnseen(false);
  });

  function foldKeyOf(key) {
    return `cell.fold.${key}`;
  }

  function readFold(key) {
    if (foldStore.has(key)) return foldStore.get(key);
    try {
      const raw = sessionStorage.getItem(foldKeyOf(key));
      const value = raw === null ? undefined : raw === "1";
      foldStore.set(key, value);
      return value;
    } catch {
      return undefined;
    }
  }

  function writeFold(key, value) {
    foldStore.set(key, value);
    try {
      sessionStorage.setItem(foldKeyOf(key), value ? "1" : "0");
    } catch {
      // ignore
    }
    if (onFoldChange) onFoldChange();
  }

  /** 一条可折叠行（思考 / 工具 / 上下文块）。 */
  function foldRow({ key, icon, tone, title, summary, status, body, open }) {
    const wrap = el("div", "sc-row sc-fold-row" + (status === "failed" ? " sc-fold-failed" : ""));
    const head = el("button", "sc-fold-head");
    head.type = "button";
    head.setAttribute("aria-expanded", open ? "true" : "false");
    if (icon) {
      const iconEl = el("span", "sc-glyph", icon);
      iconEl.dataset.status = status || "";
      iconEl.dataset.tone = tone || "";
      head.appendChild(iconEl);
    }
    const titleEl = el("span", "sc-fold-title", title);
    head.appendChild(titleEl);
    if (summary) head.appendChild(el("span", "sc-fold-summary", summary));
    const chev = el("span", "sc-chevron", open ? "⌄" : "›");
    head.appendChild(chev);
    head.addEventListener("click", () => writeFold(key, !open));
    wrap.appendChild(head);
    if (open) wrap.appendChild(body);
    return wrap;
  }

  function contextRow(row, key) {
    const stored = readFold(key);
    const open = stored === true;
    const body = el("pre", "sc-pre", row.text);
    return foldRow({
      key,
      icon: "▤",
      tone: "think",
      title: row.title,
      summary: row.summary,
      open,
      body
    });
  }

  function toolRow(row, key) {
    const open = readFold(key) === true;
    const status = row.ok === undefined ? "running" : row.ok ? "ok" : "failed";
    const view = toolViewOf({
      name: row.name,
      arguments: row.arguments,
      ...(row.preview === undefined ? {} : { preview: row.preview }),
      ...(row.ok === undefined ? {} : { ok: row.ok })
    });
    const body = el("div", "sc-tool-body");
    const addSections = (sections, prefix) => {
      for (const section of sections) {
        if (section.kind === "meta") {
          const line = el("div", "sc-tool-meta");
          line.appendChild(el("span", "sc-tool-meta-label", section.label));
          line.appendChild(el("span", "sc-tool-meta-text", section.text));
          body.appendChild(line);
        } else {
          const sec = el("div", "sc-tool-section");
          sec.appendChild(el("span", "sc-tool-label", section.label));
          const pre = el("pre", "sc-pre" + (section.kind === "code" ? " sc-code" : ""), section.text);
          if (section.tone === "warn") pre.classList.add("sc-warn");
          sec.appendChild(pre);
          body.appendChild(sec);
        }
      }
    };
    addSections(view.input, "in");
    addSections(view.output, "out");
    if (view.raw !== "") {
      const raw = el("details", "sc-raw");
      raw.appendChild(el("summary", "", "原始数据"));
      raw.appendChild(el("pre", "sc-pre", view.raw));
      body.appendChild(raw);
    }
    if (body.childNodes.length === 0) body.appendChild(el("div", "sc-muted", "（没有可显示的内容）"));
    return foldRow({
      key,
      icon: GLYPH[status],
      tone: "tool",
      status,
      title: turns.toolTitle(row.name),
      summary: row.summary,
      open,
      body
    });
  }

  function thinkingRow(row, key) {
    const open = readFold(key) === true;
    const body = el("pre", "sc-pre", row.text);
    return foldRow({
      key,
      icon: "◇",
      tone: "think",
      title: "思考",
      summary: row.summary,
      open,
      body
    });
  }

  function processBlock(turn, rows, first, key, isLive) {
    const storedKey = key;
    let open = readFold(storedKey);
    if (open === undefined) open = turn.running || turn.status === "pending";
    const wrap = el("div", "sc-process" + (open ? " sc-process-open" : ""));
    const head = el("button", "sc-turn-head");
    head.type = "button";
    head.setAttribute("aria-expanded", open ? "true" : "false");
    if (first && !turn.loadOnly) {
      const state = el("span", "sc-glyph sc-turn-glyph", TURN_GLYPH[turn.status] ?? GLYPH.running);
      state.dataset.status = turn.status;
      head.appendChild(state);
    }
    const label = el("span", "sc-turn-label");
    const parts = first
      ? turn.loadOnly
        ? [{ text: "上下文装载", kind: "state" }, { text: `${rows.length} 块`, kind: "steps" }]
        : turns.turnLabelEntries(turn)
      : [{ text: "继续", kind: "state" }];
    for (const part of parts) {
      const span = el("span", "sc-part", part.text);
      span.dataset.kind = part.kind;
      label.appendChild(span);
    }
    head.appendChild(label);
    head.appendChild(el("span", "sc-chevron", open ? "⌄" : "›"));
    head.addEventListener("click", () => writeFold(storedKey, !open));
    wrap.appendChild(head);
    if (open) {
      const rowsEl = el("div", "sc-turn-rows");
      rows.forEach((row, i) => {
        const rowKey = `${key}:r${i}`;
        if (row.kind === "thinking") rowsEl.appendChild(thinkingRow(row, rowKey));
        else if (row.kind === "context") rowsEl.appendChild(contextRow(row, rowKey));
        else if (row.kind === "notice") rowsEl.appendChild(el("p", "sc-notice", row.text));
        else if (row.kind === "tool") rowsEl.appendChild(toolRow(row, rowKey));
      });
      wrap.appendChild(rowsEl);
    }
    if (isLive) {
      // 流式区挂在运行中的过程块里（而不是块外）：思考折叠与「生成中」状态行。
      const slot = el("div", "sc-live-slot");
      if (!open) slot.style.display = "none";
      wrap.appendChild(slot);
    }
    return wrap;
  }

  function answerBubble(block, key) {
    const wrap = el("div", "sc-row sc-assistant");
    const bubble = el("div", "sc-bubble sc-assistant-bubble sc-md");
    renderMarkdown(obsidian, app, block.text, bubble, component);
    wrap.appendChild(bubble);
    const foot = el("div", "sc-bubble-foot");
    if (block.time !== undefined) {
      const date = new Date(block.time);
      const time = el("span", "sc-time", formatTime(date.toISOString()));
      time.title = date.toLocaleString();
      foot.appendChild(time);
    }
    const copy = el("button", "sc-copy", "复制");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      const ok = await copyText(block.text);
      copy.textContent = ok ? "已复制" : "复制失败";
      setTimeout(() => {
        if (copy.isConnected) copy.textContent = "复制";
      }, 1500);
    });
    foot.appendChild(copy);
    wrap.appendChild(foot);
    void key;
    return wrap;
  }

  function imageStrip(images) {
    const strip = el("div", "sc-msg-images");
    for (const ref of images) {
      const url = typeof attachmentUrl === "function" ? attachmentUrl(ref.id) : "";
      if (url === "") {
        strip.appendChild(el("span", "sc-muted", `[图片缺失：${ref.name || ref.id}]`));
        continue;
      }
      const link = el("a", "sc-msg-image-link");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener";
      const img = el("img", "sc-msg-image");
      img.src = url;
      img.alt = ref.name || "附带的图片";
      img.loading = "lazy";
      img.title = ref.name ? `${ref.name}（${ref.width}×${ref.height}，${ref.bytes} 字节）` : `${ref.width}×${ref.height}，${ref.bytes} 字节`;
      link.appendChild(img);
      strip.appendChild(link);
    }
    return strip;
  }

  function userBubble(text, tag, images) {
    const row = el("div", "sc-row sc-user");
    if (tag) row.appendChild(el("div", "sc-steer-label", tag));
    if (Array.isArray(images) && images.length > 0) row.appendChild(imageStrip(images));
    if (text !== undefined && text !== "") row.appendChild(el("div", "sc-bubble sc-user-bubble", text));
    return row;
  }

  /** 图片引用的签名片段：id 加尺寸，用于对账时判断是否变化。 */
  function imageSig(images) {
    if (!Array.isArray(images) || images.length === 0) return "";
    return images.map((ref) => ref.id).join(",");
  }

  /** 投影成 [{key, sig, build}] 的可见项列表。 */
  function itemsOf(vm) {
    const records = vm.records || [];
    const turnsList = turns.groupTurns(records, vm.running === true);
    const items = [];

    for (const turn of turnsList) {
      const turnKey = `t:${vm.sessionId}:${turn.index}`;
      if (turn.user !== undefined) {
        items.push({
          key: `${turnKey}:user`,
          sig: `u:${turn.user}:${imageSig(turn.userImages)}`,
          build: () => userBubble(turn.user, undefined, turn.userImages)
        });
      }
      const groups = turns.groupsOf(turn);
      const liveTurn = turn.running === true && vm.running === true;
      let blockIndex = 0;
      let lastRows = null;
      groups.forEach((group, gi) => {
        if (group.kind === "rows") {
          const first = blockIndex === 0;
          const blockKey = `${turnKey}:b${blockIndex}`;
          blockIndex += 1;
          const stored = readFold(blockKey);
          const open = stored === undefined ? turn.running || turn.status === "pending" : stored;
          const rowSig = group.rows
            .map((row, i) => {
              const base =
                row.kind === "thinking"
                  ? row.text
                  : row.kind === "context"
                    ? row.title + row.text
                    : row.kind === "notice"
                      ? row.text
                      : `${row.name}:${row.toolCallId}:${row.ok}:${row.preview ?? ""}`;
              const rowFold = readFold(`${blockKey}:r${i}`);
              return `${base}::${rowFold === true ? 1 : 0}`;
            })
            .join("\u0001");
          const item = {
            key: blockKey,
            sig: `blk:${first ? turns.turnLabel(turn) : "继续"}:${open ? 1 : 0}:${turn.status}:${rowSig}`,
            build: () => processBlock(turn, group.rows, first, blockKey, false)
          };
          items.push(item);
          lastRows = { item, blockKey, first, rows: group.rows };
          return;
        }
        if (group.kind === "answer") {
          items.push({
            key: `${turnKey}:ans:${gi}`,
            sig: `a:${group.block.text}:${group.block.time ?? ""}`,
            build: () => answerBubble(group.block, `${turnKey}:ans:${gi}`)
          });
          return;
        }
        if (group.kind === "said") {
          items.push({
            key: `${turnKey}:said:${gi}`,
            sig: `s:${group.text}:${imageSig(group.images)}`,
            build: () => userBubble(group.text, "插话", group.images)
          });
        }
      });
      // 运行中：流式区（思考 + 生成中）放进「正在执行」的过程块里；块还没有就补一个。
      if (liveTurn) {
        if (lastRows !== null && lastRows.item === items[items.length - 1]) {
          const { blockKey, first, rows } = lastRows;
          lastRows.item.build = () => processBlock(turn, rows, first, blockKey, true);
        } else {
          const blockKey = `${turnKey}:b${blockIndex}`;
          const first = blockIndex === 0;
          const stored = readFold(blockKey);
          const open = stored === undefined ? true : stored;
          items.push({
            key: blockKey,
            sig: `blk:${first ? turns.turnLabel(turn) : "继续"}:${open ? 1 : 0}:${turn.status}:live`,
            build: () => processBlock(turn, [], first, blockKey, true)
          });
        }
      }
      // 未读到的插话：回合结束后标"本轮未读到"，运行中标"等待模型读到"。
      turn.unread.forEach((said, index) => {
        items.push({
          key: `${turnKey}:unread:${index}`,
          sig: `un:${said.text}:${imageSig(said.images)}:${turn.running ? 1 : 0}`,
          build: () => userBubble(said.text, turn.running ? "插话 · 等待模型读到" : "插话 · 本轮未读到", said.images)
        });
      });
    }
    return { items, turnsList };
  }

  /** 增量对账：签名没变的项复用原节点，只重排/替换变化的。 */
  function reconcile(items) {
    const keep = new Set();
    for (const item of items) {
      keep.add(item.key);
      let entry = pool.get(item.key);
      if (!entry || entry.sig !== item.sig) {
        if (entry && entry.node.parentNode === containerEl) containerEl.removeChild(entry.node);
        const node = item.build();
        entry = { sig: item.sig, node };
        pool.set(item.key, entry);
      }
      containerEl.appendChild(entry.node);
    }
    for (const [key, entry] of [...pool]) {
      if (!keep.has(key)) {
        if (entry.node.parentNode === containerEl) containerEl.removeChild(entry.node);
        pool.delete(key);
      }
    }
  }

  function removeLive() {
    if (!live) return;
    for (const node of [live.thinkFold, live.head, live.textRow]) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    }
    live = null;
  }

  function ensureLive(vm) {
    if (!(vm.running && vm.live)) {
      removeLive();
      stopClock();
      return;
    }
    const thinkKey = `live:${vm.sessionId}:think`;
    if (!live) {
      // 思考与已完成回合保持一致：折叠行，默认收起；点开才看流式思考。
      const thinkFold = el("div", "sc-row sc-fold-row sc-live-think");
      const thinkHead = el("button", "sc-fold-head");
      thinkHead.type = "button";
      const thinkIcon = el("span", "sc-glyph", "◇");
      thinkIcon.dataset.tone = "think";
      thinkHead.appendChild(thinkIcon);
      thinkHead.appendChild(el("span", "sc-fold-title", "思考"));
      const thinkSummaryEl = el("span", "sc-fold-summary");
      thinkHead.appendChild(thinkSummaryEl);
      const thinkChev = el("span", "sc-chevron", "›");
      thinkHead.appendChild(thinkChev);
      const think = el("pre", "sc-pre sc-live-thinking");
      thinkHead.addEventListener("click", () => {
        writeFold(thinkKey, !(readFold(thinkKey) === true));
      });
      thinkFold.appendChild(thinkHead);
      thinkFold.appendChild(think);

      // 「生成中」状态行在思考折叠行下方。
      const head = el("div", "sc-live-head");
      head.appendChild(el("span", "sc-glyph", GLYPH.running));
      head.appendChild(el("span", "", "生成中…"));
      clockNode = el("span", "sc-clock");
      head.appendChild(clockNode);

      // 流式正文气泡：在过程块之外，作为答案气泡。
      const textRow = el("div", "sc-row sc-assistant sc-live");
      const text = el("div", "sc-bubble sc-assistant-bubble sc-live-text");
      textRow.appendChild(text);

      live = { thinkFold, thinkHead, thinkSummaryEl, thinkChev, think, head, textRow, text, thinkKey };
      startClock();
      lastLiveText = "";
      lastLiveReasoning = "";
    }
    // 折叠状态可能因重绘而变化：从 store 重新同步
    const open = readFold(thinkKey) === true;
    live.think.style.display = open ? "" : "none";
    live.thinkHead.setAttribute("aria-expanded", open ? "true" : "false");
    live.thinkChev.textContent = open ? "⌄" : "›";
    const reasoning = vm.live.reasoning || "";
    live.thinkFold.style.display = reasoning ? "" : "none";
    live.think.textContent = reasoning;
    live.thinkSummaryEl.textContent = reasoning ? turns.thinkingSummary(reasoning, true) : "";
    live.text.textContent = vm.live.text || "";
    lastLiveText = vm.live.text || "";
    lastLiveReasoning = reasoning;

    // 挂载位置：思考 + 生成中放进运行中过程块的 live 槽；正文气泡放在转录末尾。
    const slot = findByClass(containerEl, "sc-live-slot");
    const host = slot || containerEl;
    if (live.thinkFold.parentNode !== host) host.appendChild(live.thinkFold);
    if (live.head.parentNode !== host) {
      const after = live.thinkFold.nextSibling ? live.thinkFold.nextSibling : null;
      if (after) host.insertBefore(live.head, after);
      else host.appendChild(live.head);
    }
    if (live.textRow.parentNode !== containerEl || containerEl.lastElementChild !== live.textRow) {
      containerEl.appendChild(live.textRow);
    }
  }

  function startClock() {
    if (clockTimer) return;
    const update = () => {
      if (!clockNode) return;
      const vm = lastVm;
      let startedAt;
      if (vm) {
        const turnsList = turns.groupTurns(vm.records || [], true);
        const lastTurn = turnsList[turnsList.length - 1];
        startedAt = lastTurn ? lastTurn.startedAt : undefined;
      }
      clockNode.textContent = startedAt === undefined ? "" : `已工作 ${turns.formatElapsed(Date.now() - startedAt)}`;
    };
    update();
    clockTimer = setInterval(update, 1000);
  }

  function stopClock() {
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = null;
    clockNode = null;
  }

  /**
   * 重绘转录。options.preserve 用于折叠切换：不自动滚动、不点亮「新内容」，
   * 由调用方把滚动位置还回去（折叠改变了内容高度，但不是新消息）。
   */
  function render(vm, options = {}) {
    lastVm = vm;
    const { items } = itemsOf(vm);
    reconcile(items);
    ensureLive(vm);
    if (options.preserve) return;
    if (stick) scrollToBottom();
    else if (items.length > 0) setUnseen(true);
  }

  /** 流式增量：有 live 区就只更新文本节点，返回 false 表示需要整块重绘。 */
  function appendDelta(delta) {
    if (!live) return false;
    if (delta.type === "text") {
      lastLiveText += delta.text;
      live.text.textContent = lastLiveText;
    } else {
      lastLiveReasoning += delta.text;
      live.thinkFold.style.display = "";
      live.think.textContent = lastLiveReasoning;
      live.thinkSummaryEl.textContent = turns.thinkingSummary(lastLiveReasoning, true);
    }
    if (stick) scrollToBottom();
    else setUnseen(true);
    return true;
  }

  function unmount() {
    stopClock();
    removeLive();
    if (jump.parentNode) jump.parentNode.removeChild(jump);
  }

  return { render, appendDelta, scrollToBottom, unmount };
}

module.exports = { createTranscript, el, renderMarkdown, prettyArgs };
