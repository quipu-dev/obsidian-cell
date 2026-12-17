/**
 * 设置内容：面板里的「设置」tab 与 Obsidian 设置页共用同一份信息渲染。
 * 只依赖注入的 ctx；harness 的自述（名字、模型、路径、工具、页面入口）都在这里，
 * 不放进 stage。
 */
const { el } = require("./transcript.js");

function rowsOf(vm, ctx) {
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
    [
      "最近用量",
      vm.lastUsage
        ? `${vm.lastUsage.inputTokens ?? 0} 输入 / ${vm.lastUsage.outputTokens ?? 0} 输出${vm.lastUsage.cacheReadTokens ? ` / ${vm.lastUsage.cacheReadTokens} 缓存` : ""} / 共 ${vm.lastUsage.totalTokens ?? 0}`
        : "（还没有用量）"
    ],
    ["上下文窗口", vm.contextWindow ? String(vm.contextWindow) : "未声明"],
    ["工具", vm.tools.join(", ")]
  ];
  if (ctx && ctx.generationInfo) {
    try {
      const info = ctx.generationInfo();
      rows.push([
        "源码代",
        info.current === null
          ? "还没有快照"
          : `第 ${info.current} 代（保留：${info.available.map((n) => `#${n}`).join(" ") || "无"}）`
      ]);
    } catch {
      // 读取失败就不显示
    }
  }
  return rows;
}

function createSettingsPane({ ctx }) {
  const root = el("div", "sc-pane sc-settings");
  const table = el("dl", "sc-kv");
  root.appendChild(table);

  // 源码回滚（用户动作，不是模型工具）
  const genRow = el("div", "sc-actions");
  const rollbackButton = el("button", "sc-btn", "回滚到上一代源码");
  rollbackButton.type = "button";
  rollbackButton.addEventListener("click", async () => {
    if (!ctx.confirm("回到上一代源码并热替换？当前 src/ 会被覆盖。")) return;
    rollbackButton.disabled = true;
    const result = await ctx.rollback();
    rollbackButton.disabled = false;
    ctx.notice(result.ok ? `已回滚到第 ${result.generation} 代` : `回滚失败：${result.error}`);
    if (ctx.viewModel) update(ctx.viewModel());
  });
  genRow.appendChild(rollbackButton);
  root.appendChild(genRow);

  // 模型设置：本 cell 固定（写 config.json pin）或跟随机器默认
  const modelForm = el("div", "sc-model-form");
  root.appendChild(modelForm);
  modelForm.appendChild(el("div", "sc-section-title", "模型设置"));

  const scopeRow = el("label", "sc-field");
  scopeRow.appendChild(el("span", "sc-field-label", "生效范围"));
  const scopeSelect = el("select", "sc-select");
  for (const [value, label] of [["cell", "本 cell 固定（config.json pin）"], ["follow", "跟随机器默认"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    scopeSelect.appendChild(option);
  }
  scopeRow.appendChild(scopeSelect);
  modelForm.appendChild(scopeRow);

  const providerRow = el("label", "sc-field");
  providerRow.appendChild(el("span", "sc-field-label", "provider"));
  const providerSelect = el("select", "sc-select");
  providerRow.appendChild(providerSelect);
  modelForm.appendChild(providerRow);

  const modelRow = el("label", "sc-field");
  modelRow.appendChild(el("span", "sc-field-label", "model"));
  const modelSelect = el("select", "sc-select");
  modelRow.appendChild(modelSelect);
  modelForm.appendChild(modelRow);

  const thinkRow = el("label", "sc-field");
  thinkRow.appendChild(el("span", "sc-field-label", "思考强度"));
  const thinkSelect = el("select", "sc-select");
  for (const level of ["auto", "off", "low", "medium", "high", "max"]) {
    const option = document.createElement("option");
    option.value = level;
    option.textContent = level;
    thinkSelect.appendChild(option);
  }
  thinkRow.appendChild(thinkSelect);
  modelForm.appendChild(thinkRow);

  const modelActions = el("div", "sc-actions");
  const saveModelButton = el("button", "sc-btn", "保存到本 cell");
  saveModelButton.type = "button";
  const saveMachineButton = el("button", "sc-btn", "写为机器默认");
  saveMachineButton.type = "button";
  modelActions.appendChild(saveModelButton);
  modelActions.appendChild(saveMachineButton);
  modelForm.appendChild(modelActions);
  const modelHint = el("div", "sc-muted", "");
  modelForm.appendChild(modelHint);

  let current = null;
  let catalogKey = "";

  function fillModels(providerId, selectedModel) {
    modelSelect.textContent = "";
    const provider = current ? current.providers.find((entry) => entry.id === providerId) : null;
    const models = provider ? provider.models : [];
    for (const model of models) {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = model.name && model.name !== model.id ? `${model.id}（${model.name}）` : model.id;
      modelSelect.appendChild(option);
    }
    if (selectedModel && models.some((model) => model.id === selectedModel)) modelSelect.value = selectedModel;
  }

  function applyChoice(choice) {
    if (!current || current.providers.length === 0) return;
    let providerId = choice && choice.provider;
    if (!current.providers.some((entry) => entry.id === providerId)) {
      providerId = current.providers[0].id;
    }
    providerSelect.value = providerId;
    fillModels(providerId, choice && choice.model);
    const level = choice && choice.thinkingLevel && choice.thinkingLevel !== "" ? choice.thinkingLevel : choice && choice.reasoningEffort ? choice.reasoningEffort : "auto";
    thinkSelect.value = ["auto", "off", "low", "medium", "high", "max"].includes(level) ? level : "auto";
  }

  function syncForm(vm) {
    current = ctx.modelCatalog ? ctx.modelCatalog() : null;
    if (!current) return;
    const key = JSON.stringify({
      providers: current.providers,
      machineDefault: current.machineDefault,
      cellPin: current.cellPin
    });
    if (key === catalogKey) return;
    catalogKey = key;

    providerSelect.textContent = "";
    for (const provider of current.providers) {
      const option = document.createElement("option");
      option.value = provider.id;
      option.textContent = provider.name && provider.name !== provider.id ? `${provider.id}（${provider.name}）` : provider.id;
      providerSelect.appendChild(option);
    }
    if (current.providers.length === 0) {
      modelHint.textContent = current.errors && current.errors.length
        ? `✗ 读不到模型目录：${current.errors.join("；")}`
        : "✗ models.json 里没有可用的 provider";
    } else if (current.cellPin) {
      scopeSelect.value = "cell";
      applyChoice({ provider: current.cellPin.provider, model: current.cellPin.model, reasoningEffort: current.cellPin.reasoningEffort });
      modelHint.textContent = "本 cell 固定（config.json 的 model）";
    } else {
      scopeSelect.value = "follow";
      applyChoice(current.machineDefault || { provider: vm.profile.provider, model: vm.profile.model });
      modelHint.textContent = current.machineDefault
        ? `跟随机器默认：${current.machineDefault.provider} / ${current.machineDefault.model} / ${current.machineDefault.thinkingLevel}`
        : "没有机器默认，跟随代码默认（官方端点）";
    }
    if (current.settingsError) modelHint.textContent += ` · settings.json：${current.settingsError}`;
  }

  providerSelect.addEventListener("change", () => {
    if (scopeSelect.value === "cell") fillModels(providerSelect.value, null);
    else fillModels(providerSelect.value, null);
  });
  scopeSelect.addEventListener("change", () => {
    if (!current) return;
    if (scopeSelect.value === "follow" && current.machineDefault) applyChoice(current.machineDefault);
    if (scopeSelect.value === "cell" && current.cellPin) {
      applyChoice({ provider: current.cellPin.provider, model: current.cellPin.model, reasoningEffort: current.cellPin.reasoningEffort });
    }
  });

  function choiceOf() {
    return { provider: providerSelect.value, model: modelSelect.value, thinkingLevel: thinkSelect.value };
  }

  saveModelButton.addEventListener("click", () => {
    const follow = scopeSelect.value === "follow";
    const result = follow ? ctx.setCellModel(null) : ctx.setCellModel(choiceOf());
    if (!result.ok) {
      ctx.notice(`保存失败：${(result.errors || ["未知错误"]).join("；")}`);
      return;
    }
    catalogKey = "";
    ctx.notice(follow ? "已清除本 cell 的模型 pin（跟随机器默认）" : `已保存本 cell 模型：${choiceOf().provider} / ${choiceOf().model}`);
    if (ctx.viewModel) update(ctx.viewModel());
  });

  saveMachineButton.addEventListener("click", () => {
    const result = ctx.setMachineDefault(choiceOf());
    if (!result.ok) {
      ctx.notice(`写机器默认失败：${(result.errors || ["未知错误"]).join("；")}`);
      return;
    }
    catalogKey = "";
    ctx.notice("已写入机器默认（影响所有跟随默认的 cell）");
    if (ctx.viewModel) update(ctx.viewModel());
  });

  const hint = el("div", "sc-muted", "对话与会话属于 harness 外壳；这个细胞自己的正文页面在「页面」视图里（下面可以打开）。");
  root.appendChild(hint);
  const openPage = el("button", "sc-btn", "打开页面");
  openPage.type = "button";
  openPage.addEventListener("click", () => ctx.openView("stage"));
  root.appendChild(openPage);

  function update(vm) {
    table.textContent = "";
    for (const [key, value] of rowsOf(vm, ctx)) {
      const dt = el("dt", "sc-kv-key", key);
      const dd = el("dd", "sc-kv-value", value);
      table.appendChild(dt);
      table.appendChild(dd);
    }
    const info = ctx.generationInfo ? ctx.generationInfo() : { available: [], current: null };
    const earlier = info.available.filter((n) => info.current === null || n < info.current);
    rollbackButton.disabled = earlier.length === 0 || vm.running;
    syncForm(vm);
  }

  return { el: root, update };
}

/** Obsidian 设置页（插件设置里的那一页）。 */
function renderSettingsTab({ obsidian, containerEl, ctx, rerender }) {
  const { Setting } = obsidian;
  containerEl.empty();
  const vm = ctx.viewModel();
  new Setting(containerEl).setName("Softlet Cell").setHeading();
  if (!vm) {
    new Setting(containerEl).setName("状态").setDesc("cell 尚未加载");
    return;
  }
  for (const [key, value] of rowsOf(vm, ctx)) {
    new Setting(containerEl).setName(key).setDesc(String(value));
  }
  new Setting(containerEl)
    .setName("模型选择")
    .setDesc("在面板的「设置」tab 里可以固定本 cell 的 provider / model / 思考强度，或写为机器默认。");
  new Setting(containerEl)
    .setName("源码回滚")
    .setDesc("回到上一代已生效的 src/ 快照并热替换（保留最近 3 代）")
    .addButton((button) =>
      button.setButtonText("回滚").onClick(async () => {
        const result = await ctx.rollback();
        ctx.notice(result.ok ? `已回滚到第 ${result.generation} 代` : `回滚失败：${result.error}`);
        if (typeof rerender === "function") rerender();
      })
    );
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
        if (!ctx.confirm("清空全部会话与附件？此操作不可恢复。")) return;
        if (ctx.clearMemory()) ctx.notice("记忆已清空");
        else ctx.notice("回合运行中，先停止");
      })
    );
}

module.exports = { createSettingsPane, renderSettingsTab };
