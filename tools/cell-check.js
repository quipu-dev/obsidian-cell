#!/usr/bin/env node
/**
 * 细胞契约检查（离线为主，可选 --live 经 CDP 连一个运行中的 Obsidian）。
 *
 *   node tools/cell-check.js [cellDir] [--live] [--obsidian http://127.0.0.1:9333]
 *
 * 离线检查：必需文件、manifest/agent 身份与约定、main.js 的 PLUGIN_ID、src 语法、
 * stage/shell 边界、catalog 条目。--live：插件已加载、loadError 为空、cell 就绪。
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function walk(dir, suffix, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, suffix, out);
    else if (entry.isFile() && entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

const REQUIRED = [
  "manifest.json",
  "agent.json",
  "main.js",
  "src/boot.js",
  "src/tokens.css",
  "src/host/cell.js",
  "src/host/boundary.js",
  "src/shell/index.js",
  "src/stage/App.js",
  "AGENTS.md",
  "README.md",
  "catalog/README.md"
];

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function checkCell(cellDir) {
  const root = path.resolve(cellDir);
  const errors = [];
  const info = {};

  for (const rel of REQUIRED) {
    if (!fs.existsSync(path.join(root, rel))) errors.push(`缺少必需文件 ${rel}`);
  }

  let manifest = null;
  let agent = null;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  } catch (error) {
    errors.push(`manifest.json 不是合法 JSON：${error.message}`);
  }
  try {
    agent = JSON.parse(fs.readFileSync(path.join(root, "agent.json"), "utf8"));
  } catch (error) {
    errors.push(`agent.json 不是合法 JSON：${error.message}`);
  }

  if (manifest) {
    info.pluginId = manifest.id;
    if (typeof manifest.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(manifest.id)) {
      errors.push("manifest.id 必须是小写字母、数字和连字符");
    }
    if (typeof manifest.name !== "string" || manifest.name.trim() === "") errors.push("manifest.name 缺失");
    if (manifest.isDesktopOnly !== true) errors.push("manifest.isDesktopOnly 应为 true（插件依赖 Node 能力）");
  }
  if (agent) {
    info.cellId = agent.id;
    info.cellName = agent.name;
    if (typeof agent.id !== "string" || !UUID_V4.test(agent.id)) errors.push("agent.id 必须是 UUID v4");
    if (typeof agent.name !== "string" || agent.name.trim() === "") errors.push("agent.name 缺失");
    if (!agent.runtime || agent.runtime.entry !== "main.js") errors.push("agent.runtime.entry 应为 main.js");
  }
  if (manifest && agent && typeof manifest.id === "string" && typeof agent.id === "string") {
    const expected = `softlet-${agent.id.slice(0, 8)}`;
    if (manifest.id !== expected) {
      errors.push(`manifest.id 应为 softlet-<agent.id 前 8 位>（期望 ${expected}，实际 ${manifest.id}）`);
    }
  }

  if (manifest && typeof manifest.id === "string") {
    try {
      const mainText = fs.readFileSync(path.join(root, "main.js"), "utf8");
      const match = mainText.match(/const PLUGIN_ID = "([^"]+)";/);
      if (!match) errors.push("main.js 缺少 const PLUGIN_ID = \"…\";");
      else if (match[1] !== manifest.id) errors.push(`main.js 的 PLUGIN_ID（${match[1]}）与 manifest.id（${manifest.id}）不一致`);
    } catch {
      // 缺 main.js 已报
    }
  }

  // 语法
  const jsFiles = [...walk(path.join(root, "src"), ".js"), ...walk(path.join(root, "tools"), ".js"), path.join(root, "main.js")];
  for (const file of jsFiles) {
    if (!fs.existsSync(file)) continue;
    const rel = path.relative(root, file);
    try {
      new vm.Script(fs.readFileSync(file, "utf8"), { filename: rel });
    } catch (error) {
      errors.push(`语法错误 ${rel}: ${error.message}`);
    }
  }

  // 边界
  try {
    delete require.cache[require.resolve(path.join(root, "src", "host", "boundary.js"))];
    const { checkBoundary } = require(path.join(root, "src", "host", "boundary.js"));
    const checked = checkBoundary(root);
    if (!checked.ok) for (const item of checked.errors) errors.push(`边界违规：${item}`);
  } catch (error) {
    errors.push(`边界检查失败：${String((error && error.message) || error)}`);
  }

  // catalog：每个能力条目都要有 description 行
  const catalogDir = path.join(root, "catalog");
  if (fs.existsSync(catalogDir)) {
    for (const file of fs.readdirSync(catalogDir).filter((name) => name.endsWith(".md") && name !== "README.md")) {
      const text = fs.readFileSync(path.join(catalogDir, file), "utf8");
      if (!/^description:\s*\S+/m.test(text)) errors.push(`catalog/${file} 缺少 description 行`);
    }
  }

  info.files = { js: jsFiles.length };
  return { ok: errors.length === 0, errors, info };
}

// ---------- 可选的实时探针（CDP） ----------

async function probeLive(obsidianUrl, pluginId) {
  const base = (obsidianUrl || "http://127.0.0.1:9333").replace(/\/+$/, "");
  const targets = await (await fetch(`${base}/json`)).json();
  const page = targets.find((entry) => entry.type === "page");
  if (!page) throw new Error("CDP 没有可用的 page target");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id === undefined) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  });
  const send = (method, params = {}) => {
    const id = nextId++;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  const expression = `(() => {
    const p = app.plugins.plugins[${JSON.stringify(pluginId)}];
    if (!p) return { loaded: false };
    return {
      loaded: true,
      loadError: p.loadError || null,
      hasCell: !!p.cell,
      ready: !!(p.cell && p.cell.ready),
      running: !!(p.cell && p.cell.running),
      tools: p.cell ? p.cell.tools.names : [],
      views: p.views ? p.views.size : 0
    };
  })()`;
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  socket.close();
  return result.result ? result.result.value : result.value;
}

async function main() {
  const args = process.argv.slice(2);
  let cellDir = path.resolve(__dirname, "..");
  let live = false;
  let obsidianUrl = process.env.OBS_CDP || "http://127.0.0.1:9333";
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--live") live = true;
    else if (arg === "--obsidian") obsidianUrl = args[++i];
    else if (!arg.startsWith("--")) cellDir = path.resolve(arg);
    else {
      console.error(`未知参数 ${arg}`);
      process.exit(2);
    }
  }

  const result = checkCell(cellDir);
  if (result.ok) {
    console.log(`契约检查通过：${result.info.cellName || "?"}（cell ${result.info.cellId}，插件 ${result.info.pluginId}）`);
  } else {
    console.error(result.errors.join("\n"));
    process.exit(1);
  }

  if (live) {
    try {
      const status = await probeLive(obsidianUrl, result.info.pluginId);
      if (!status.loaded) {
        console.error(`实时探针：Obsidian 里没有加载插件 ${result.info.pluginId}`);
        process.exit(1);
      }
      if (status.loadError) {
        console.error(`实时探针：插件加载错误：${status.loadError}`);
        process.exit(1);
      }
      if (!status.hasCell) {
        console.error("实时探针：插件已加载但没有 cell 实例");
        process.exit(1);
      }
      console.log(`实时探针通过：插件已加载、cell 就绪、工具 ${status.tools.join(", ")}、打开的视图 ${status.views}`);
    } catch (error) {
      console.error(`实时探针失败：${String((error && error.message) || error)}`);
      process.exit(1);
    }
  }
}

if (require.main === module) void main();

module.exports = { checkCell };
