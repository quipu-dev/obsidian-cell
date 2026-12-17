/**
 * Obsidian 适配层（启动层，相当于 softlet cell 里的 main.ts + start.js）。
 *
 * 它只做四件事：
 *   1. 向 Obsidian 注册面板/命令/设置（所有 id 带插件 id 前缀）；
 *   2. 解析路径：闭包根 = 插件目录，数据根 = <vault>/.softlet/<plugin-id>；
 *   3. 用 createRequire 从 src/ 加载可变源码（纯 CommonJS，无构建步骤）；
 *   4. 编排 apply：校验源码语法 → 清 require 缓存 → 载入新模块图 → 自检并换新 Cell，
 *      失败则回滚缓存、旧 Cell 继续服务。
 *
 * 这一层几乎不改；改它需要重新启用插件。
 */
const {
  Plugin,
  ItemView,
  PluginSettingTab,
  Setting,
  Notice
} = require("obsidian");
const obsidian = require("obsidian");
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const crypto = require("crypto");
const { createRequire } = require("module");

const PLUGIN_ID = "softlet-cf30cb91";
const VIEW_TYPE = `${PLUGIN_ID}-panel`;

function listFilesRecursive(dir, suffix, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFilesRecursive(full, suffix, out);
    else if (entry.isFile() && entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

class SoftletCellView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return "Softlet Cell";
  }

  getIcon() {
    return "bot";
  }

  async onOpen() {
    await this.plugin.attachView(this);
  }

  async onClose() {
    this.plugin.detachView(this);
  }
}

class SoftletCellPlugin extends Plugin {
  async onload() {
    this.baseDir = this.app.vault.adapter.getBasePath();
    this.cellDir = path.resolve(
      this.baseDir,
      this.manifest.dir || path.join(".obsidian", "plugins", PLUGIN_ID)
    );
    this.dataDir = path.join(this.baseDir, ".softlet", PLUGIN_ID);
    this.stateFile = path.join(this.dataDir, "host-state.json");
    fs.mkdirSync(this.dataDir, { recursive: true });
    // Node 的 require 会把符号链接解析成 realpath，模块缓存的 key 也是 realpath：
    // 插件目录可能是符号链接（安装时常见），清理缓存要同时认两种前缀。
    this.cachePrefixes = [this.cellDir + path.sep];
    try {
      this.cachePrefixes.push(fs.realpathSync(this.cellDir) + path.sep);
    } catch {
      // ignore
    }
    this.cellReq = createRequire(path.join(this.cellDir, "main.js"));
    this.jobs = null;
    this.cell = null;
    this.activeView = null;
    this.unmount = null;
    this.loadError = null;
    this.appliedHash = null;

    this.host = {
      prepareApply: () => this.prepareApply(),
      swap: () => this.swap()
    };

    this.registerView(VIEW_TYPE, (leaf) => new SoftletCellView(leaf, this));
    this.addRibbonIcon("bot", "Softlet Cell", () => void this.activateView());
    this.addCommand({
      id: "open-panel",
      name: "打开对话面板",
      callback: () => void this.activateView()
    });
    this.addCommand({
      id: "new-session",
      name: "新建会话",
      callback: () => {
        if (this.cell && !this.cell.newSession()) new Notice("回合运行中，先停止或等它结束");
      }
    });
    this.addCommand({
      id: "apply",
      name: "应用源码改动（apply）",
      callback: () => void this.applyFromCommand()
    });
    this.addSettingTab(new SoftletSettingTab(this.app, this));

    this.bootInitial();
  }

  onunload() {
    this.detachView(this.activeView);
    try {
      this.app.workspace.detachLeavesOfType(VIEW_TYPE);
    } catch {
      // ignore
    }
    if (this.cell) {
      try {
        this.cell.dispose("unload");
      } catch (error) {
        console.error("[softlet-cell] dispose failed", error);
      }
      this.cell = null;
    }
  }

  // ---------- 路径与状态 ----------

  cellOptions() {
    return {
      obsidian,
      app: this.app,
      plugin: this,
      cellDir: this.cellDir,
      vaultDir: this.baseDir,
      dataDir: this.dataDir,
      jobs: this.jobs,
      host: this.host,
      log: (...args) => console.log("[softlet-cell]", ...args)
    };
  }

  readHostState() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
    } catch {
      return {};
    }
  }

  writeHostState(value) {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, this.stateFile);
    } catch (error) {
      console.error("[softlet-cell] write host state failed", error);
    }
  }

  // ---------- 加载与热替换 ----------

  bootInitial() {
    try {
      // 插件重新启用时 Node 的模块缓存还在上一代：先清掉，保证读的是磁盘上的当前源码。
      const cache = this.cellReq.cache || require.cache;
      for (const key of Object.keys(cache)) {
        if (this.isCellModule(key)) delete cache[key];
      }
      const boot = this.cellReq(path.join(this.cellDir, "src", "boot.js"));
      if (!this.jobs) this.jobs = boot.createJobs({ dataDir: this.dataDir });
      this.cell = boot.createCell(this.cellOptions());
      this.cell.ready.catch((error) => {
        this.loadError = String((error && error.stack) || error);
        console.error("[softlet-cell] cell init failed", error);
      });
      this.appliedHash = this.hashSource();
      this.writeHostState({ appliedHash: this.appliedHash });
    } catch (error) {
      this.loadError = String((error && error.stack) || error);
      console.error("[softlet-cell] load failed", error);
    }
  }

  /** 可变源码的摘要：src/**\/*.js 与 styles.css。 */
  hashSource() {
    const files = [
      ...listFilesRecursive(path.join(this.cellDir, "src"), ".js"),
      path.join(this.cellDir, "styles.css")
    ].sort();
    const hash = crypto.createHash("sha256");
    for (const file of files) {
      let content = "";
      try {
        content = fs.readFileSync(file, "utf8");
      } catch {
        content = "";
      }
      hash.update(path.relative(this.cellDir, file));
      hash.update("\0");
      hash.update(content);
      hash.update("\0");
    }
    return hash.digest("hex");
  }

  prepareApply() {
    try {
      const newHash = this.hashSource();
      const tools = this.cell ? this.cell.tools.names : [];
      if (newHash === this.appliedHash) {
        return { ok: true, unchanged: true, tools, newHash };
      }
      const files = listFilesRecursive(path.join(this.cellDir, "src"), ".js").sort();
      for (const file of files) {
        const rel = path.relative(this.cellDir, file);
        const code = fs.readFileSync(file, "utf8");
        try {
          // 只做语法解析，不执行：执行发生在 swap 的 require 里（失败会回滚）
          new vm.Script(code, { filename: rel });
        } catch (error) {
          return { ok: false, error: `语法错误 ${rel}: ${error.message}` };
        }
      }
      for (const name of ["manifest.json", "agent.json"]) {
        try {
          JSON.parse(fs.readFileSync(path.join(this.cellDir, name), "utf8"));
        } catch (error) {
          return { ok: false, error: `${name} 不是合法 JSON: ${error.message}` };
        }
      }
      return { ok: true, unchanged: false, pendingReload: true, tools, newHash };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  /**
   * 把新源码换进正在运行的 cell：清掉旧模块缓存，载入新模块图、建新 Cell 并等它 init 完成。
   * 任何一步失败都恢复旧缓存并抛出——旧 Cell 继续服务。
   */
  isCellModule(key) {
    return this.cachePrefixes.some((prefix) => key.startsWith(prefix));
  }

  async swap() {
    const cache = this.cellReq.cache || require.cache;
    const snapshot = new Map();
    for (const key of Object.keys(cache)) {
      if (this.isCellModule(key)) {
        snapshot.set(key, cache[key]);
        delete cache[key];
      }
    }
    let newCell = null;
    try {
      const boot = this.cellReq(path.join(this.cellDir, "src", "boot.js"));
      newCell = boot.createCell(this.cellOptions());
      await newCell.ready;
      const oldCell = this.cell;
      this.cell = newCell;
      this.appliedHash = this.hashSource();
      this.writeHostState({ appliedHash: this.appliedHash });
      this.loadError = null;
      if (oldCell) {
        try {
          oldCell.dispose("reload");
        } catch (error) {
          console.error("[softlet-cell] old cell dispose failed", error);
        }
      }
      if (this.activeView) this.mountCellInto(this.activeView);
      new Notice("Softlet Cell：源码已热替换");
      return true;
    } catch (error) {
      for (const key of Object.keys(cache)) {
        if (this.isCellModule(key)) delete cache[key];
      }
      for (const [key, value] of snapshot) cache[key] = value;
      if (newCell) {
        try {
          newCell.dispose("failed-swap");
        } catch {
          // ignore
        }
      }
      throw error;
    }
  }

  async applyFromCommand() {
    const prepared = this.prepareApply();
    if (!prepared.ok) {
      new Notice(`apply 失败：${prepared.error}`);
      return;
    }
    if (prepared.unchanged) {
      new Notice("apply: 源码未变（unchanged）");
      return;
    }
    if (this.cell && this.cell.running) {
      new Notice("回合运行中：让 agent 调 apply，或在回合结束后再试");
      return;
    }
    try {
      await this.swap();
      // 没有回合在交接：新 Cell 不会自动续跑，只需要把界面挂上去
    } catch (error) {
      new Notice(`apply 失败：${String((error && error.message) || error)}`);
    }
  }

  // ---------- 视图 ----------

  async activateView() {
    const { workspace } = this.app;
    for (const entry of workspace.getLeavesOfType(VIEW_TYPE)) {
      if (!entry.view || entry.view.plugin !== this) entry.detach();
    }
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) || workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async attachView(view) {
    this.activeView = view;
    if (this.loadError) {
      view.contentEl.setText(`Softlet Cell 加载失败：\n${this.loadError}`);
      return;
    }
    if (this.cell && this.cell.ready) {
      try {
        await this.cell.ready;
      } catch {
        // init 错误已记在 cell 侧
      }
    }
    this.mountCellInto(view);
  }

  mountCellInto(view) {
    if (!this.cell) {
      view.contentEl.setText(`Softlet Cell 加载失败：\n${this.loadError || "没有可用的 cell"}`);
      return;
    }
    try {
      if (this.unmount) {
        try {
          this.unmount();
        } catch {
          // ignore
        }
        this.unmount = null;
      }
      const ui = this.cellReq(path.join(this.cellDir, "src", "ui.js"));
      this.unmount = ui.mount({
        cell: this.cell,
        containerEl: view.contentEl,
        view,
        obsidian,
        app: this.app
      });
    } catch (error) {
      console.error("[softlet-cell] mount failed", error);
      view.contentEl.setText(`界面挂载失败：\n${String((error && error.stack) || error)}`);
    }
  }

  detachView(view) {
    if (!view) return;
    if (this.activeView === view) {
      this.activeView = null;
      if (this.unmount) {
        try {
          this.unmount();
        } catch {
          // ignore
        }
        this.unmount = null;
      }
    }
  }
}

class SoftletSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    const plugin = this.plugin;

    new Setting(containerEl).setName("Softlet Cell").setHeading();

    if (plugin.loadError) {
      new Setting(containerEl)
        .setName("加载错误")
        .setDesc(plugin.loadError);
    }

    const cell = plugin.cell;
    const vm = cell ? cell.viewModel() : null;

    new Setting(containerEl)
      .setName("闭包目录（可自改源码）")
      .setDesc(plugin.cellDir);
    new Setting(containerEl)
      .setName("数据目录（记忆，被 ignore）")
      .setDesc(plugin.dataDir);
    if (vm) {
      new Setting(containerEl)
        .setName("模型")
        .setDesc(
          vm.profileError
            ? `配置错误：${vm.profileError}`
            : `${vm.profile.provider} / ${vm.profile.model}（来源 ${vm.profileSource}）；密钥：${vm.credentialStatus === "configured" ? "已配置" : vm.credentialMessage || "缺失"}`
        );
      new Setting(containerEl)
        .setName("工具")
        .setDesc(vm.tools.join(", "));
    }

    new Setting(containerEl)
      .setName("新建会话")
      .setDesc("开一个新的会话记忆")
      .addButton((button) =>
        button.setButtonText("新建").onClick(() => {
          if (plugin.cell && plugin.cell.newSession()) new Notice("已新建会话");
          else new Notice("回合运行中，先停止");
        })
      );

    new Setting(containerEl)
      .setName("清空记忆")
      .setDesc("删除 dataDir 里的会话与附件（不可恢复）")
      .addButton((button) =>
        button
          .setWarning()
          .setButtonText("清空")
          .onClick(() => {
            if (plugin.cell && plugin.cell.clearMemory()) new Notice("记忆已清空");
            else new Notice("回合运行中，先停止");
          })
      );
  }
}

module.exports = SoftletCellPlugin;
