/**
 * 会话 tab：列出/切换/改名/删除会话、新建会话、清空记忆。
 * 只依赖注入的 ctx。
 */
const { el } = require("./transcript.js");

function createSessionsPane({ ctx }) {
  const root = el("div", "sc-pane sc-sessions");
  const list = el("div", "sc-session-list");
  const actions = el("div", "sc-actions");
  root.appendChild(list);
  root.appendChild(actions);

  const newButton = el("button", "sc-btn", "新建会话");
  newButton.type = "button";
  newButton.addEventListener("click", () => {
    if (!ctx.newSession()) ctx.notice("回合运行中，先停止或等它结束");
  });
  const clearButton = el("button", "sc-btn sc-danger", "清空记忆");
  clearButton.type = "button";
  clearButton.addEventListener("click", () => {
    if (!ctx.confirm("清空全部会话与附件？此操作不可恢复。")) return;
    if (ctx.clearMemory()) ctx.notice("记忆已清空");
    else ctx.notice("回合运行中，先停止或等它结束");
  });
  actions.appendChild(newButton);
  actions.appendChild(clearButton);

  function startRename(entry, titleEl, vm) {
    const input = el("input", "sc-session-rename");
    input.type = "text";
    input.value = entry.title;
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (save) => {
      if (done) return;
      done = true;
      if (save) {
        const value = input.value.trim();
        if (value === "") {
          ctx.notice("标题不能为空");
        } else if (!ctx.renameSession(entry.id, value)) {
          ctx.notice("改名失败");
        }
      }
      if (ctx.viewModel) update(ctx.viewModel());
      else input.blur();
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        commit(false);
      }
    });
    input.addEventListener("blur", () => commit(true));
    void vm;
  }

  function update(vm) {
    list.textContent = "";
    for (const entry of vm.sessions) {
      const row = el("div", "sc-session-row" + (entry.id === vm.sessionId ? " sc-current" : ""));
      const head = el("div", "sc-session-head");
      const titleEl = el("span", "sc-session-title", entry.title);
      head.appendChild(titleEl);
      const renameButton = el("button", "sc-btn sc-mini", "改名");
      renameButton.type = "button";
      renameButton.disabled = vm.running;
      renameButton.addEventListener("click", (event) => {
        event.stopPropagation();
        startRename(entry, titleEl, vm);
      });
      const deleteButton = el("button", "sc-btn sc-mini sc-danger", "删除");
      deleteButton.type = "button";
      deleteButton.disabled = vm.running;
      deleteButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (ctx.confirm(`删除会话「${entry.title}」？`) && !ctx.deleteSession(entry.id)) ctx.notice("删除失败（回合运行中）");
      });
      head.appendChild(renameButton);
      head.appendChild(deleteButton);
      const idEl = el("span", "sc-session-id", entry.id);
      row.appendChild(head);
      row.appendChild(idEl);
      row.addEventListener("click", () => {
        if (!ctx.selectSession(entry.id)) ctx.notice("切换失败（回合运行中或会话不存在）");
      });
      list.appendChild(row);
    }
    if (vm.sessions.length === 0) list.appendChild(el("div", "sc-muted", "还没有会话"));
    newButton.disabled = vm.running;
    clearButton.disabled = vm.running;
  }

  return { el: root, update };
}

module.exports = { createSessionsPane };
