#!/usr/bin/env node
/**
 * 从模板铸一个新 cell（主仓 cell:new 的等价物）。
 *
 *   node tools/cell-new.js <target> [--name name] [--vault <vaultDir>] [--copy] [--from <templateDir>] [--no-git]
 *
 * 做的事：复制闭包（跳过 .git / 记忆 / 本地配置）→ 铸新 cell id 与 plugin id →
 * 改 manifest.json / agent.json / main.js → 替换文本里的旧身份 → git init + 基线提交 →
 * 契约检查 →（可选）安装进 vault 的 .obsidian/plugins（默认符号链接，--copy 复制目录）。
 * 不记录谱系：新 cell 与模板是平级的两个细胞。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { checkCell } = require("./cell-check.js");

const EXCLUDED = new Set([
  ".git",
  "node_modules",
  "data",
  ".softlet",
  "dist",
  ".tmp",
  "tmp",
  "config.json",
  "coverage"
]);

function parseArgs(argv) {
  const options = { target: null, name: null, vault: null, copy: false, from: null, git: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--name") options.name = argv[++i];
    else if (arg === "--vault") options.vault = argv[++i];
    else if (arg === "--from") options.from = argv[++i];
    else if (arg === "--copy") options.copy = true;
    else if (arg === "--no-git") options.git = false;
    else if (arg.startsWith("--")) throw new Error(`未知参数 ${arg}`);
    else if (options.target === null) options.target = arg;
    else throw new Error(`多余参数 ${arg}`);
  }
  if (!options.target) throw new Error("用法：node tools/cell-new.js <target> [--name name] [--vault <vaultDir>] [--copy]");
  return options;
}

function copyClosure(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (EXCLUDED.has(entry.name) || entry.name.endsWith(".log")) continue;
    fs.cpSync(path.join(from, entry.name), path.join(to, entry.name), { recursive: true });
  }
}

function walkTextFiles(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTextFiles(full, out);
    else if (entry.isFile() && /\.(md|js|json|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function replaceInFiles(root, replacements) {
  for (const file of walkTextFiles(root)) {
    const rel = path.relative(root, file);
    if (rel.startsWith(".git" + path.sep)) continue;
    let text = fs.readFileSync(file, "utf8");
    let changed = false;
    for (const [from, to] of replacements) {
      if (from && from !== to && text.includes(from)) {
        text = text.split(from).join(to);
        changed = true;
      }
    }
    if (changed) fs.writeFileSync(file, text, "utf8");
  }
}

function ensureVaultIgnored(vaultDir) {
  const file = path.join(vaultDir, ".gitignore");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    text = "";
  }
  if (/^\.softlet\/$/m.test(text)) return;
  const next = text === "" || text.endsWith("\n") ? `${text}.softlet/\n` : `${text}\n.softlet/\n`;
  fs.writeFileSync(file, next, "utf8");
}

function gitBaseline(dir, message) {
  const run = (args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  run(["init", "-q"]);
  run(["add", "-A"]);
  run(["commit", "-qm", message]);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const template = path.resolve(options.from || path.join(__dirname, ".."));
  const target = path.resolve(options.target);
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    throw new Error(`目标目录已存在且非空：${target}`);
  }

  const oldManifest = JSON.parse(fs.readFileSync(path.join(template, "manifest.json"), "utf8"));
  const oldAgent = JSON.parse(fs.readFileSync(path.join(template, "agent.json"), "utf8"));
  const oldPluginId = oldManifest.id;
  const oldCellId = oldAgent.id;
  const oldName = oldAgent.name;

  copyClosure(template, target);

  const cellId = crypto.randomUUID();
  const pluginId = `softlet-${cellId.slice(0, 8)}`;
  const name = options.name || path.basename(target);

  const manifestFile = path.join(target, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  manifest.id = pluginId;
  manifest.name = options.name ? `Softlet Cell · ${options.name}` : "Softlet Cell";
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const agentFile = path.join(target, "agent.json");
  const agent = JSON.parse(fs.readFileSync(agentFile, "utf8"));
  agent.id = cellId;
  agent.name = name;
  fs.writeFileSync(agentFile, `${JSON.stringify(agent, null, 2)}\n`, "utf8");

  const mainFile = path.join(target, "main.js");
  const mainText = fs.readFileSync(mainFile, "utf8");
  const nextMain = mainText.replace(/const PLUGIN_ID = "[^"]+";/, `const PLUGIN_ID = "${pluginId}";`);
  if (nextMain === mainText) throw new Error("没找到 main.js 里的 PLUGIN_ID 常量");
  fs.writeFileSync(mainFile, nextMain, "utf8");

  // 文档/界面里的旧身份换成新的
  replaceInFiles(target, [
    [oldPluginId, pluginId],
    [oldCellId, cellId]
  ]);
  if (oldName && oldName !== name) {
    // 只换文档与 stage 里的展示名，不动代码标识符
    for (const rel of ["README.md", "AGENTS.md", "src/stage/App.js"]) {
      const file = path.join(target, rel);
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, "utf8");
      fs.writeFileSync(file, text.split(oldName).join(name), "utf8");
    }
  }

  if (options.git) {
    try {
      gitBaseline(target, `new cell ${name}: baseline`);
    } catch (error) {
      console.warn(`警告：git 基线提交失败（${String((error && error.message) || error)}）；可稍后手工 git init`);
    }
  }

  const checked = checkCell(target);
  if (!checked.ok) {
    console.error("契约检查失败：");
    console.error(checked.errors.join("\n"));
    process.exit(1);
  }
  console.log(`已创建 cell：${name}（cell ${cellId}，插件 ${pluginId}）`);
  console.log(`  目录：${target}`);

  if (options.vault) {
    const vault = path.resolve(options.vault);
    const pluginsDir = path.join(vault, ".obsidian", "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    const dest = path.join(pluginsDir, pluginId);
    if (fs.existsSync(dest)) throw new Error(`vault 里已有同名插件目录：${dest}`);
    if (options.copy) {
      fs.cpSync(target, dest, { recursive: true });
      console.log(`  已复制安装到：${dest}`);
    } else {
      fs.symlinkSync(path.relative(pluginsDir, target), dest, "dir");
      console.log(`  已符号链接安装到：${dest}`);
    }
    ensureVaultIgnored(vault);
    console.log(`  下一步：在 Obsidian 打开该 vault 并启用插件 ${pluginId}；命令面板里有「Softlet Cell：打开面板 / 打开页面」。`);
  }
}

try {
  main();
} catch (error) {
  console.error(String((error && error.message) || error));
  process.exit(1);
}
