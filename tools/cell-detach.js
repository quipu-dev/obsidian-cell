#!/usr/bin/env node
/**
 * 脱离验证（主仓 cell:detach 的等价物）：把当前 cell 复制成一个独立 vault 的插件目录，
 * 证明它不依赖源位置也能活。
 *
 *   node tools/cell-detach.js <newVaultDir> [--cell <dir>] [--copy] [--no-git]
 *
 * 复制集合避开 .git / 记忆 / 本地配置；保留同一个 cell 身份与 plugin id（这是“搬走的同一个细胞”）。
 * 安装到 <newVaultDir>/.obsidian/plugins/<plugin-id>/ 后，检查契约、语法、边界，并确认
 * 文本里不再出现源目录/源 vault 的绝对路径。在 Obsidian 里打开新 vault 即可运行。
 */
const fs = require("fs");
const path = require("path");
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
  const options = { vault: null, cell: path.resolve(__dirname, ".."), git: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cell") options.cell = argv[++i];
    else if (arg === "--no-git") options.git = false;
    else if (arg === "--copy") continue; // 永远复制（脱离就是复制出来的）
    else if (arg.startsWith("--")) throw new Error(`未知参数 ${arg}`);
    else if (options.vault === null) options.vault = arg;
    else throw new Error(`多余参数 ${arg}`);
  }
  if (!options.vault) throw new Error("用法：node tools/cell-detach.js <newVaultDir> [--cell <dir>]");
  return options;
}

function copyClosure(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (EXCLUDED.has(entry.name) || entry.name.endsWith(".log")) continue;
    fs.cpSync(path.join(from, entry.name), path.join(to, entry.name), { recursive: true });
  }
}

function walkFiles(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile() && /\.(md|js|json|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const cellDir = path.resolve(options.cell);
  const vault = path.resolve(options.vault);
  const manifest = JSON.parse(fs.readFileSync(path.join(cellDir, "manifest.json"), "utf8"));
  const pluginId = manifest.id;

  const pluginsDir = path.join(vault, ".obsidian", "plugins");
  fs.mkdirSync(pluginsDir, { recursive: true });
  const dest = path.join(pluginsDir, pluginId);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) throw new Error(`目标已存在且非空：${dest}`);

  copyClosure(cellDir, dest);

  if (options.git) {
    try {
      const run = (args) => execFileSync("git", args, { cwd: dest, stdio: "pipe" });
      run(["init", "-q"]);
      run(["add", "-A"]);
      run(["commit", "-qm", "detached cell baseline"]);
    } catch (error) {
      console.warn(`警告：git 基线提交失败（${String((error && error.message) || error)}）`);
    }
  }

  const ignoreFile = path.join(vault, ".gitignore");
  let ignoreText = "";
  try {
    ignoreText = fs.readFileSync(ignoreFile, "utf8");
  } catch {
    ignoreText = "";
  }
  if (!/^\.softlet\/$/m.test(ignoreText)) {
    fs.writeFileSync(ignoreFile, ignoreText === "" || ignoreText.endsWith("\n") ? `${ignoreText}.softlet/\n` : `${ignoreText}\n.softlet/\n`);
  }

  // 契约/语法/边界
  const checked = checkCell(dest);
  if (!checked.ok) {
    console.error("脱离后的 cell 契约检查失败：");
    console.error(checked.errors.join("\n"));
    process.exit(1);
  }

  // 确认没有源位置绝对路径的残留
  const vaultParent = path.dirname(vault);
  const forbidden = [cellDir, path.dirname(cellDir)];
  const leaks = [];
  for (const file of walkFiles(dest)) {
    const text = fs.readFileSync(file, "utf8");
    for (const needle of forbidden) {
      if (needle.length > 8 && text.includes(needle)) leaks.push(`${path.relative(dest, file)} 引用了源路径 ${needle}`);
    }
  }
  if (leaks.length > 0) {
    console.error("脱离验证失败（残留源路径引用）：");
    console.error(leaks.join("\n"));
    process.exit(1);
  }

  console.log(`已脱离到：${dest}（cell ${checked.info.cellId}，插件 ${pluginId}）`);
  console.log(`  vault：${vault}（父目录 ${vaultParent}）`);
  console.log("  契约/语法/边界通过，文本里没有源路径引用；在 Obsidian 里打开该 vault 并启用插件即可运行。");
  console.log("  记忆从空开始：<newVault>/.softlet/<plugin-id>/");
}

try {
  main();
} catch (error) {
  console.error(String((error && error.message) || error));
  process.exit(1);
}
