/**
 * Obsidian 适配层（启动层，相当于 softlet cell 里的 main.ts + start.js）。
 *
 * 它只做四件事：
 *   1. 向 Obsidian 注册两个视图（stage 页面 / shell 面板）、命令与设置；
 *   2. 解析路径：闭包根 = 插件目录，数据根 = <vault>/.softlet/<plugin-id>；
 *   3. 用 createRequire 从 src/ 加载可变源码（纯 CommonJS，无构建步骤），
 *      把 ctx 注入 shell.mountShell / stage.mountStage；
 *   4. 编排 apply：校验语法、边界与身份文件 → 清 require 缓存 → 载入新模块图 →
 *      自检并换新 Cell（失败回滚缓存、旧 Cell 继续服务），成功则重挂所有打开的视图。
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
const viewTypeOf = (kind) => `${PLUGIN_ID}-${kind}`;

function listFilesRecursive(dir, suffixes, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFilesRecursive(full, suffixes, out);
    else if (entry.isFile() && suffixes.some((suffix) => entry.name.endsWith(suffix))) out.push(full);
  }
  return out;
}

class CellView extends ItemView {
  constructor(leaf, plugin, kind) {
    super(leaf);
    this.plugin = plugin;
    this.kind = kind;
  }

  getViewType() {
    return viewTypeOf(this.kind);
  }

  getDisplayText() {
    return this.kind === "stage" ? "Softlet Cell 页面" : "Softlet Cell 面板";
  }

  getIcon() {
    return this.kind === "stage" ? "layout-template" : "bot";
  }

  async onOpen() {
    await this.plugin.attachView(this, this.kind);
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
    /** 活性契约：观测站读它判断这个实例在不在跑（见 catalog/runtime-status.md）。 */
    this.runFile = path.join(this.dataDir, "run.json");
    this.startedAt = new Date().toISOString();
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
    /** view -> { kind, unmount }：所有打开着的 stage/shell 视图。 */
    this.views = new Map();
    /** css 相对路径 -> <style> 元素。 */
    this.styleEls = new Map();
    this.loadError = null;
    this.appliedHash = null;
    this.bootHash = null;

    this.host = {
      prepareApply: () => this.prepareApply(),
      swap: () => this.swap()
    };

    this.registerView(viewTypeOf("stage"), (leaf) => new CellView(leaf, this, "stage"));
    this.registerView(viewTypeOf("shell"), (leaf) => new CellView(leaf, this, "shell"));
    this.addRibbonIcon("bot", "Softlet Cell 面板", () => void this.activateView("shell"));
    this.addCommand({
      id: "open-panel",
      name: "打开面板",
      callback: () => void this.activateView("shell")
    });
    this.addCommand({
      id: "open-page",
      name: "打开页面",
      callback: () => void this.activateView("stage")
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
    this.addCommand({
      id: "rollback",
      name: "回滚到上一代源码",
      callback: () => void this.rollbackFromCommand()
    });
    this.addSettingTab(new SoftletSettingTab(this.app, this));

    this.bootInitial();
    this.writeRunState();
    // 心跳：Obsidian 进程活着、插件已加载时每 5 秒刷新 lastSeenAt；卸载时删掉文件。
    this.statusTimer = setInterval(() => this.writeRunState(), 5000);
  }

  onunload() {
    if (this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
    try {
      fs.rmSync(this.runFile, { force: true });
    } catch {
      // ignore
    }
    for (const [view] of [...this.views]) this.detachView(view);
    this.views.clear();
    for (const style of this.styleEls.values()) style.remove();
    this.styleEls.clear();
    for (const kind of ["stage", "shell"]) {
      try {
        this.app.workspace.detachLeavesOfType(viewTypeOf(kind));
      } catch {
        // ignore
      }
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

  /** 写活性文件（`<dataDir>/run.json`）：在跑 / 心跳 / 当前代号 / 是否有回合。只报告事实，不改源码。 */
  writeRunState() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const state = this.readHostState();
      let cellRealDir = this.cellDir;
      try {
        cellRealDir = fs.realpathSync(this.cellDir);
      } catch {
        // 路径不在盘上时保持原样
      }
      const value = {
        pluginId: PLUGIN_ID,
        cellDir: this.cellDir,
        cellRealDir,
        vaultDir: this.baseDir,
        dataDir: this.dataDir,
        pid: process.pid,
        startedAt: this.startedAt,
        lastSeenAt: new Date().toISOString(),
        generation: Number.isInteger(state.generation) ? state.generation : null,
        appliedHash: this.appliedHash,
        bootHash: this.bootHash,
        running: !!(this.cell && this.cell.running),
        loadError: this.loadError
      };
      const tmp = `${this.runFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, this.runFile);
    } catch (error) {
      console.error("[softlet-cell] write run state failed", error);
    }
  }

  /** 把 cellDir 里的 css 注入成 <style>（同一份更新内容，不重复创建）。 */
  loadCss(rel) {
    const file = path.resolve(this.cellDir, rel);
    if (!file.startsWith(this.cellDir + path.sep) && !file.startsWith((this.cachePrefixes[1] || this.cellDir) + path.sep)) {
      return;
    }
    let css = "";
    try {
      css = fs.readFileSync(file, "utf8");
    } catch {
      return;
    }
    const key = rel;
    let style = this.styleEls.get(key);
    if (!style) {
      style = document.createElement("style");
      style.dataset.softletCss = `${PLUGIN_ID}:${key}`;
      document.head.appendChild(style);
      this.styleEls.set(key, style);
    }
    style.textContent = css;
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
      this.bootHash = this.hashBoot();
      this.snapshotApplied();
      this.loadCss("src/tokens.css");
    } catch (error) {
      this.loadError = String((error && error.stack) || error);
      console.error("[softlet-cell] load failed", error);
    }
  }

  /** 可变源码的摘要：src/**\/*.js 与 src/**\/*.css（含 tokens.css 与两套样式）。 */
  hashSource() {
    const files = listFilesRecursive(path.join(this.cellDir, "src"), [".js", ".css"]).sort();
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

  /** 启动层（main.js）的摘要：改了它热替换不会更新它，只能重新启用插件。 */
  hashBoot() {
    try {
      return crypto.createHash("sha256").update(fs.readFileSync(path.join(this.cellDir, "main.js"), "utf8")).digest("hex");
    } catch {
      return null;
    }
  }

  isCellModule(key) {
    return this.cachePrefixes.some((prefix) => key.startsWith(prefix));
  }

  // ---------- 代级快照与回滚 ----------

  generationsDir() {
    return path.join(this.dataDir, "generations");
  }

  /** 把当前已生效的 src/ 快照成新的一代，保留最近 3 代；同时写 host-state。 */
  snapshotApplied() {
    try {
      const state = this.readHostState();
      const generations = this.generationsDir();
      fs.mkdirSync(generations, { recursive: true });
      const generation = Number.isInteger(state.generation) ? state.generation + 1 : 1;
      const dir = path.join(generations, String(generation));
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      fs.cpSync(path.join(this.cellDir, "src"), path.join(dir, "src"), { recursive: true });
      const KEEP = 3;
      for (const name of fs.readdirSync(generations)) {
        const n = Number(name);
        if (Number.isInteger(n) && n <= generation - KEEP) {
          fs.rmSync(path.join(generations, name), { recursive: true, force: true });
        }
      }
      this.writeHostState({ appliedHash: this.appliedHash, bootHash: this.bootHash, generation });
      this.writeRunState();
    } catch (error) {
      console.error("[softlet-cell] snapshot applied source failed", error);
    }
  }

  generationInfo() {
    const state = this.readHostState();
    const available = [];
    try {
      for (const name of fs.readdirSync(this.generationsDir())) {
        const n = Number(name);
        if (Number.isInteger(n) && fs.existsSync(path.join(this.generationsDir(), name, "src"))) available.push(n);
      }
    } catch {
      // 没有 generations 目录：还没快照过
    }
    available.sort((a, b) => a - b);
    return { current: Number.isInteger(state.generation) ? state.generation : null, available };
  }

  /** 用上一代快照覆盖 src/ 并走正常的热替换；用户动作，不是模型工具。 */
  async rollback() {
    if (!this.cell) return { ok: false, error: "没有可用的 cell" };
    if (this.cell.running) return { ok: false, error: "回合运行中，先停止或等它结束" };
    const info = this.generationInfo();
    const candidates = info.available.filter((n) => info.current === null || n < info.current);
    if (candidates.length === 0) return { ok: false, error: "没有更早的一代可回滚" };
    const target = candidates[candidates.length - 1];
    const from = path.join(this.generationsDir(), String(target), "src");
    const to = path.join(this.cellDir, "src");
    fs.rmSync(to, { recursive: true, force: true });
    fs.cpSync(from, to, { recursive: true });
    try {
      await this.swap();
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
    return { ok: true, generation: target };
  }

  async rollbackFromCommand() {
    const result = await this.rollback();
    if (result.ok) new Notice(`Softlet Cell：已回滚到第 ${result.generation} 代源码`);
    else new Notice(`回滚失败：${result.error}`);
  }

  prepareApply() {
    try {
      const newHash = this.hashSource();
      const tools = this.cell ? this.cell.tools.names : [];
      const bootChanged = this.bootHash !== null && this.hashBoot() !== this.bootHash;
      if (newHash === this.appliedHash) {
        return { ok: true, unchanged: true, tools, newHash, bootChanged };
      }
      const files = listFilesRecursive(path.join(this.cellDir, "src"), [".js"]).sort();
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
      // stage / shell 二分的边界是机器可检查的契约（src/host/boundary.js）
      try {
        const boundary = this.cellReq(path.join(this.cellDir, "src", "host", "boundary.js"));
        const checked = boundary.checkBoundary(this.cellDir);
        if (!checked.ok) return { ok: false, error: `边界违规：${checked.errors.join("；")}` };
      } catch (error) {
        return { ok: false, error: `边界检查失败：${String((error && error.message) || error)}` };
      }
      return { ok: true, unchanged: false, pendingReload: true, tools, newHash, bootChanged };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
  }

  /**
   * 把新源码换进正在运行的 cell：清掉旧模块缓存，载入新模块图、建新 Cell 并等它 init 完成。
   * 任何一步失败都恢复旧缓存并抛出——旧 Cell 继续服务。
   */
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
      this.loadError = null;
      this.loadCss("src/tokens.css");
      this.snapshotApplied();
      if (oldCell) {
        try {
          oldCell.dispose("reload");
        } catch (error) {
          console.error("[softlet-cell] old cell dispose failed", error);
        }
      }
      // 换代后所有打开的视图都用新模块图重挂（ctx.cell 指向新实例）
      for (const [view, record] of [...this.views]) {
        this.mountView(view, record.kind);
      }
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
      new Notice(prepared.bootChanged ? "apply: src 未变；main.js 有改动，需重新启用插件" : "apply: 源码未变（unchanged）");
      return;
    }
    if (this.cell && this.cell.running) {
      new Notice("回合运行中：让 agent 调 apply，或在回合结束后再试");
      return;
    }
    try {
      await this.swap();
      if (prepared.bootChanged) new Notice("Softlet Cell：src 已热替换；main.js 有改动，需重新启用插件才生效");
    } catch (error) {
      new Notice(`apply 失败：${String((error && error.message) || error)}`);
    }
  }

  // ---------- 视图与注入的 ctx ----------

  makeContext(view, kind) {
    const plugin = this;
    return {
      kind,
      obsidian,
      app: this.app,
      plugin,
      view,
      containerEl: view.contentEl,
      get cell() {
        return plugin.cell;
      },
      subscribe(listener) {
        return plugin.cell ? plugin.cell.subscribe(listener) : () => {};
      },
      viewModel() {
        return plugin.cell ? plugin.cell.viewModel() : null;
      },
      sendUser(text, images) {
        return plugin.cell ? plugin.cell.sendUser(text, images) : Promise.resolve({ ok: false, error: "没有可用的 cell" });
      },
      stop() {
        return plugin.cell ? plugin.cell.stop() : false;
      },
      newSession() {
        return plugin.cell ? plugin.cell.newSession() : false;
      },
      selectSession(id) {
        return plugin.cell ? plugin.cell.selectSession(id) : false;
      },
      clearMemory() {
        return plugin.cell ? plugin.cell.clearMemory() : false;
      },
      steer(text, images) {
        return plugin.cell ? plugin.cell.steer(text, images) : { ok: false, error: "没有可用的 cell" };
      },
      admitAttachment(data, name) {
        if (!plugin.cell) return { ok: false, error: "没有可用的 cell" };
        try {
          return { ok: true, ref: plugin.cell.admitAttachment(data, name) };
        } catch (error) {
          return { ok: false, error: String((error && error.message) || error) };
        }
      },
      attachmentUrl(id) {
        return plugin.cell ? plugin.cell.attachmentUrl(id) : "";
      },
      continueTurn() {
        return plugin.cell ? plugin.cell.continueTurn() : false;
      },
      renameSession(id, title) {
        return plugin.cell ? plugin.cell.renameSession(id, title) : false;
      },
      deleteSession(id) {
        return plugin.cell ? plugin.cell.deleteSession(id) : false;
      },
      modelCatalog() {
        try {
          const cfg = plugin.cellReq(path.join(plugin.cellDir, "src", "host", "config.js"));
          return cfg.catalogForUi({ cellDir: plugin.cellDir });
        } catch (error) {
          return { providers: [], errors: [String((error && error.message) || error)], machineDefault: null, cellPin: null };
        }
      },
      setCellModel(choice) {
        try {
          const cfg = plugin.cellReq(path.join(plugin.cellDir, "src", "host", "config.js"));
          const result = choice === null ? cfg.clearCellModelPin(plugin.cellDir) : cfg.writeCellModelPin(plugin.cellDir, choice);
          if (result.ok && plugin.cell) plugin.cell.refreshConfig();
          return result;
        } catch (error) {
          return { ok: false, errors: [String((error && error.message) || error)] };
        }
      },
      setMachineDefault(choice) {
        try {
          const cfg = plugin.cellReq(path.join(plugin.cellDir, "src", "host", "config.js"));
          const result = cfg.writeMachineSettings(choice);
          if (result.ok && plugin.cell) plugin.cell.refreshConfig();
          return result;
        } catch (error) {
          return { ok: false, errors: [String((error && error.message) || error)] };
        }
      },
      rollback() {
        return plugin.rollback();
      },
      generationInfo() {
        return plugin.generationInfo();
      },
      jobs: {
        list() {
          return plugin.jobs ? plugin.jobs.list() : [];
        },
        foregroundSeconds() {
          try {
            const jobsMod = plugin.cellReq(path.join(plugin.cellDir, "src", "host", "jobs.js"));
            return jobsMod.FOREGROUND_SECONDS || 60;
          } catch {
            return 60;
          }
        },
        output(id) {
          if (!plugin.jobs) return { id, text: "", bytes: 0, truncated: false };
          try {
            return plugin.jobs.output(id);
          } catch (error) {
            return { id, text: String((error && error.message) || error), bytes: 0, truncated: false };
          }
        },
        stop(id) {
          if (!plugin.jobs) return { ok: false, error: "没有任务服务" };
          try {
            const info = plugin.jobs.stop(id);
            if (plugin.cell) plugin.cell.emit({ type: "jobs" });
            return { ok: true, job: info };
          } catch (error) {
            return { ok: false, error: String((error && error.message) || error) };
          }
        },
        clear() {
          if (!plugin.jobs) return { ok: true, removed: 0 };
          try {
            const removed = plugin.jobs.clear();
            if (plugin.cell) plugin.cell.emit({ type: "jobs" });
            return { ok: true, removed };
          } catch (error) {
            return { ok: false, error: String((error && error.message) || error) };
          }
        },
        subscribe(listener) {
          const jobs = plugin.jobs;
          if (!jobs || typeof jobs.on !== "function") return () => {};
          const off = () => jobs.off("exit", listener);
          jobs.on("exit", listener);
          return off;
        }
      },
      confirm(message) {
        try {
          return window.confirm(message);
        } catch {
          return false;
        }
      },
      openView(other) {
        return plugin.activateView(other);
      },
      loadCss(rel) {
        return plugin.loadCss(rel);
      },
      notice(message) {
        new Notice(message);
      },
      log(...args) {
        console.log("[softlet-cell]", ...args);
      }
    };
  }

  async activateView(kind) {
    const type = viewTypeOf(kind);
    const { workspace } = this.app;
    for (const entry of workspace.getLeavesOfType(type)) {
      if (!entry.view || entry.view.plugin !== this) entry.detach();
    }
    let leaf = workspace.getLeavesOfType(type)[0];
    if (!leaf) {
      // 页面在主工作区，面板在右侧栏（侧栏没有就退到主区）
      leaf = kind === "stage"
        ? workspace.getLeaf("tab")
        : workspace.getRightLeaf(false) || workspace.getLeaf(true);
      await leaf.setViewState({ type, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async attachView(view, kind) {
    this.views.set(view, { kind });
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
    this.mountView(view, kind);
  }

  mountView(view, kind) {
    const previous = this.views.get(view);
    if (previous && previous.unmount) {
      try {
        previous.unmount();
      } catch (error) {
        console.error("[softlet-cell] unmount failed", error);
      }
    }
    if (!this.cell) {
      view.contentEl.setText(`Softlet Cell 加载失败：\n${this.loadError || "没有可用的 cell"}`);
      return;
    }
    try {
      const ctx = this.makeContext(view, kind);
      const entry = kind === "stage" ? "src/stage/App.js" : "src/shell/index.js";
      const mod = this.cellReq(path.join(this.cellDir, entry));
      const handle = kind === "stage" ? mod.mountStage(ctx) : mod.mountShell(ctx);
      this.views.set(view, { kind, unmount: handle && handle.unmount });
    } catch (error) {
      console.error("[softlet-cell] mount failed", error);
      view.contentEl.setText(`界面挂载失败：\n${String((error && error.stack) || error)}`);
      this.views.set(view, { kind });
    }
  }

  detachView(view) {
    if (!view) return;
    const record = this.views.get(view);
    if (record && record.unmount) {
      try {
        record.unmount();
      } catch (error) {
        console.error("[softlet-cell] unmount failed", error);
      }
    }
    this.views.delete(view);
  }
}

class SoftletSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const plugin = this.plugin;
    const ctx = plugin.makeContext({ contentEl: this.containerEl }, "settings");
    if (plugin.loadError) {
      this.containerEl.empty();
      new Setting(this.containerEl).setName("Softlet Cell").setHeading();
      new Setting(this.containerEl).setName("加载错误").setDesc(plugin.loadError);
      return;
    }
    try {
      const settings = plugin.cellReq(path.join(plugin.cellDir, "src", "shell", "settings.js"));
      settings.renderSettingsTab({ obsidian, containerEl: this.containerEl, ctx, rerender: () => this.display() });
    } catch (error) {
      this.containerEl.empty();
      new Setting(this.containerEl).setName("Softlet Cell").setHeading();
      new Setting(this.containerEl).setName("设置页加载失败").setDesc(String((error && error.message) || error));
    }
  }
}

module.exports = SoftletCellPlugin;
