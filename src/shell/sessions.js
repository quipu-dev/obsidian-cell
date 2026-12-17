/**
 * 会话 tab：列出/切换会话、新建会话、清空记忆。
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
    if (ctx.clearMemory()) ctx.notice("记忆已清空");
    else ctx.notice("回合运行中，先停止或等它结束");
  });
  actions.appendChild(newButton);
  actions.appendChild(clearButton);

  function update(vm) {
    list.textContent = "";
    for (const entry of vm.sessions) {
      const row = el("button", "sc-session-row" + (entry.id === vm.sessionId ? " sc-current" : ""));
      row.type = "button";
      const title = el("span", "sc-session-title", entry.title);
      const id = el("span", "sc-session-id", entry.id);
      row.appendChild(title);
      row.appendChild(id);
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
