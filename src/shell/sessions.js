/**
 * 会话 tab：列出/搜索/切换/改名/删除会话、新建会话、清空记忆。
 * 只依赖注入的 ctx。
 */
const { el } = require("./transcript.js");

const COPY_LABEL = {
  idle: "复制会话 ID",
  copied: "已复制",
  failed: "复制失败"
};

/** 列表里给人类看的短时间戳（月-日 时:分）。 */
function formatStamp(ms) {
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 按标题或 id 过滤，空查询保留全部。纯函数，供测试。 */
function filterSessions(sessions, query) {
  const needle = String(query || "").trim().toLowerCase();
  if (needle === "") return [...sessions];
  return sessions.filter(
    (session) =>
      String(session.title || "").toLowerCase().includes(needle) ||
      String(session.id || "").toLowerCase().includes(needle)
  );
}

function writeClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true, () => false);
    }
  } catch {
    // fall through
  }
  return Promise.resolve(false);
}

function createSessionsPane({ ctx }) {
  const root = el("div", "sc-pane sc-sessions");
  const head = el("div", "sc-sessions-head");
  const search = el("input", "sc-search");
  search.type = "search";
  search.placeholder = "按标题或会话 id 搜索";
  head.appendChild(search);
  const newButton = el("button", "sc-btn", "新建会话");
  newButton.type = "button";
  newButton.addEventListener("click", () => {
    if (ctx.newSession()) {
      query = "";
      search.value = "";
      if (ctx.viewModel) update(ctx.viewModel());
      ctx.focusNewestChat && ctx.focusNewestChat();
    } else {
      ctx.notice("回合运行中，先停止或等它结束");
    }
  });
  head.appendChild(newButton);
  root.appendChild(head);
  const list = el("div", "sc-session-list");
  root.appendChild(list);
  const actions = el("div", "sc-actions");
  const clearButton = el("button", "sc-btn sc-danger", "清空记忆");
  clearButton.type = "button";
  clearButton.addEventListener("click", () => {
    if (!ctx.confirm("清空全部会话与附件？此操作不可恢复。")) return;
    if (ctx.clearMemory()) {
      ctx.notice("记忆已清空");
      if (ctx.viewModel) update(ctx.viewModel());
    } else {
      ctx.notice("回合运行中，先停止或等它结束");
    }
  });
  actions.appendChild(clearButton);
  root.appendChild(actions);

  let query = "";
  let openMenuId = null;
  let menuStep = "actions";
  let renameId = null;
  let pendingCopy = null;

  search.addEventListener("input", () => {
    query = search.value;
    if (ctx.viewModel) update(ctx.viewModel());
  });

  // 点击列表之外关闭菜单
  function closeMenu() {
    if (openMenuId === null) return;
    openMenuId = null;
    menuStep = "actions";
    renameId = null;
    pendingCopy = null;
    if (ctx.viewModel) update(ctx.viewModel());
  }
  document.addEventListener("click", (event) => {
    if (openMenuId === null) return;
    const target = event.target;
    if (target && target.closest && target.closest(".sc-session-menu, .sc-session-more")) return;
    closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && openMenuId !== null) closeMenu();
  });

  function rowOf(entry, vm) {
    const row = el("div", "sc-session-row" + (entry.id === vm.sessionId ? " sc-current" : ""));
    const main = el("button", "sc-session-main");
    main.type = "button";
    const titleEl = el("span", "sc-session-title", entry.title || "新会话");
    const metaEl = el("span", "sc-session-meta", (entry.mtime ? formatStamp(entry.mtime) : "") + (entry.id === vm.sessionId ? " · 当前" : ""));
    main.appendChild(titleEl);
    main.appendChild(metaEl);
    main.addEventListener("click", () => {
      if (entry.id === vm.sessionId) return;
      if (!ctx.selectSession(entry.id)) ctx.notice("切换失败（回合运行中或会话不存在）");
    });
    row.appendChild(main);

    const more = el("button", "sc-btn sc-mini sc-session-more", "⋯");
    more.type = "button";
    more.title = "会话操作";
    more.setAttribute("aria-label", `会话 ${entry.title || entry.id} 的操作`);
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      if (openMenuId === entry.id) {
        closeMenu();
        return;
      }
      openMenuId = entry.id;
      menuStep = "actions";
      renameId = null;
      pendingCopy = null;
      if (ctx.viewModel) update(ctx.viewModel());
    });
    row.appendChild(more);

    if (openMenuId === entry.id) {
      const menu = el("div", "sc-session-menu");
      if (renameId === entry.id) {
        const input = el("input", "sc-session-rename");
        input.type = "text";
        input.value = entry.title || "";
        menu.appendChild(input);
        const buttons = el("div", "sc-session-menu-actions");
        const save = el("button", "sc-btn sc-mini", "保存");
        save.type = "button";
        const cancel = el("button", "sc-btn sc-mini", "取消");
        cancel.type = "button";
        buttons.appendChild(save);
        buttons.appendChild(cancel);
        menu.appendChild(buttons);
        const commit = (ok) => {
          if (ok) {
            const value = input.value.replace(/\s+/g, " ").trim();
            if (value === "") {
              ctx.notice("标题不能为空");
              return;
            }
            if (!ctx.renameSession(entry.id, value)) ctx.notice("改名失败");
          }
          renameId = null;
          if (ctx.viewModel) update(ctx.viewModel());
        };
        save.addEventListener("click", () => commit(true));
        cancel.addEventListener("click", () => commit(false));
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            commit(false);
          }
        });
        setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
      } else if (menuStep === "confirm") {
        const text = el("div", "sc-session-confirm", `删除会话「${entry.title || entry.id}」？`);
        menu.appendChild(text);
        const buttons = el("div", "sc-session-menu-actions");
        const yes = el("button", "sc-btn sc-mini sc-danger", "确认删除");
        yes.type = "button";
        yes.disabled = vm.running || entry.id === vm.sessionId;
        yes.addEventListener("click", () => {
          openMenuId = null;
          menuStep = "actions";
          if (!ctx.deleteSession(entry.id)) ctx.notice("删除失败（回合运行中或当前会话）");
          else if (ctx.viewModel) update(ctx.viewModel());
        });
        const no = el("button", "sc-btn sc-mini", "取消");
        no.type = "button";
        no.addEventListener("click", () => {
          menuStep = "actions";
          if (ctx.viewModel) update(ctx.viewModel());
        });
        buttons.appendChild(yes);
        buttons.appendChild(no);
        menu.appendChild(buttons);
        if (entry.id === vm.sessionId) {
          menu.appendChild(el("div", "sc-muted", "当前会话不能删除"));
        }
      } else {
        const copy = el("button", "sc-btn sc-mini sc-session-menu-item", COPY_LABEL.idle);
        copy.type = "button";
        copy.textContent = pendingCopy === "copied" ? COPY_LABEL.copied : pendingCopy === "failed" ? COPY_LABEL.failed : COPY_LABEL.idle;
        copy.addEventListener("click", async () => {
          const ok = await writeClipboard(entry.id);
          pendingCopy = ok ? "copied" : "failed";
          if (ctx.viewModel) update(ctx.viewModel());
        });
        const rename = el("button", "sc-btn sc-mini sc-session-menu-item", "改会话名");
        rename.type = "button";
        rename.addEventListener("click", () => {
          renameId = entry.id;
          menuStep = "actions";
          if (ctx.viewModel) update(ctx.viewModel());
        });
        const remove = el("button", "sc-btn sc-mini sc-danger sc-session-menu-item", "删除");
        remove.type = "button";
        remove.disabled = entry.id === vm.sessionId;
        remove.title = entry.id === vm.sessionId ? "当前会话不能删除" : "";
        remove.addEventListener("click", () => {
          if (remove.disabled) return;
          menuStep = "confirm";
          if (ctx.viewModel) update(ctx.viewModel());
        });
        menu.appendChild(copy);
        menu.appendChild(rename);
        menu.appendChild(remove);
      }
      row.appendChild(menu);
    }
    return row;
  }

  function update(vm) {
    list.textContent = "";
    if (openMenuId !== null && !vm.sessions.some((entry) => entry.id === openMenuId)) closeMenu();
    const shown = filterSessions(vm.sessions, query);
    for (const entry of shown) list.appendChild(rowOf(entry, vm));
    if (shown.length === 0) {
      list.appendChild(el("div", "sc-muted", vm.sessions.length === 0 ? "还没有会话" : "没有匹配的会话"));
    }
    newButton.disabled = vm.running;
    clearButton.disabled = vm.running;
  }

  return { el: root, update };
}

module.exports = { createSessionsPane, filterSessions, formatStamp };
