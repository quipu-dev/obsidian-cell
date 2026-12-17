/**
 * 设置内容：面板里的「设置」tab 与 Obsidian 设置页共用同一份信息渲染。
 * 只依赖注入的 ctx；harness 的自述（名字、模型、路径、工具、页面入口）都在这里，
 * 不放进 stage。
 */
const { el } = require("./transcript.js");

function rowsOf(vm) {
  const rows = [
    ["闭包目录（可自改源码）", vm.env.cellDir],
    ["数据目录（记忆，被 ignore）", vm.env.dataDir],
    ["vault 目录（用户数据）", vm.env.vaultDir],
    [
      "模型",
      vm.profileError
        ? `配置错误：${vm.profileError}`
        : `${vm.profile.provider} / ${vm.profile.model}（来源 ${vm.profileSource}）`
    ],
    ["密钥", vm.credentialStatus === "configured" ? `已配置（${vm.profile.apiKeyEnv || "默认变量"}）` : vm.credentialMessage || "缺失"],
    ["工具", vm.tools.join(", ")]
  ];
  return rows;
}

function createSettingsPane({ ctx }) {
  const root = el("div", "sc-pane sc-settings");
  const table = el("dl", "sc-kv");
  root.appendChild(table);
  const hint = el("div", "sc-muted", "对话与会话属于 harness 外壳；这个细胞自己的正文页面在「页面」视图里（下面可以打开）。");
  root.appendChild(hint);
  const openPage = el("button", "sc-btn", "打开页面");
  openPage.type = "button";
  openPage.addEventListener("click", () => ctx.openView("stage"));
  root.appendChild(openPage);

  function update(vm) {
    table.textContent = "";
    for (const [key, value] of rowsOf(vm)) {
      const dt = el("dt", "sc-kv-key", key);
      const dd = el("dd", "sc-kv-value", value);
      table.appendChild(dt);
      table.appendChild(dd);
    }
  }

  return { el: root, update };
}

/** Obsidian 设置页（插件设置里的那一页）。 */
function renderSettingsTab({ obsidian, containerEl, ctx }) {
  const { Setting } = obsidian;
  containerEl.empty();
  const vm = ctx.viewModel();
  new Setting(containerEl).setName("Softlet Cell").setHeading();
  if (!vm) {
    new Setting(containerEl).setName("状态").setDesc("cell 尚未加载");
    return;
  }
  for (const [key, value] of rowsOf(vm)) {
    new Setting(containerEl).setName(key).setDesc(String(value));
  }
  new Setting(containerEl)
    .setName("页面")
    .setDesc("这个细胞自己的正文视图（stage；默认为空，由 agent 生长）")
    .addButton((button) => button.setButtonText("打开页面").onClick(() => ctx.openView("stage")));
  new Setting(containerEl)
    .setName("新建会话")
    .addButton((button) =>
      button.setButtonText("新建").onClick(() => {
        if (ctx.newSession()) ctx.notice("已新建会话");
        else ctx.notice("回合运行中，先停止");
      })
    );
  new Setting(containerEl)
    .setName("清空记忆")
    .setDesc("删除数据目录里的会话与附件（不可恢复）")
    .addButton((button) =>
      button.setWarning().setButtonText("清空").onClick(() => {
        if (ctx.clearMemory()) ctx.notice("记忆已清空");
        else ctx.notice("回合运行中，先停止");
      })
    );
}

module.exports = { createSettingsPane, renderSettingsTab };
