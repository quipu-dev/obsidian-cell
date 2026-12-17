/**
 * stage / shell 二分边界的机器检查。
 *
 * 规则（与主仓 ADR-MJYW513X 同构）：
 *   1. 依赖单向：stage 与 shell 互不 import，也不能 import host 内部模块或 src/ 下的其他文件；
 *      它们只依赖 Node 内置模块与注入的 ctx。
 *   2. 主题归 token：shell/stage 的 css 只消费 tokens.css 里定义的 --cell-*，不得出现 :root 或
 *      自己定义变量/调色板。
 *
 * prepareApply 与 tools/check-boundary.js 共用这一份实现。
 */
const fs = require("fs");
const path = require("path");
const { builtinModules } = require("module");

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

function requiresOf(text) {
  return [...text.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
}

function isBuiltin(spec) {
  const name = spec.startsWith("node:") ? spec.slice(5) : spec;
  return builtinModules.includes(name);
}

function definedTokens(css) {
  return new Set([...css.matchAll(/--([a-z0-9-]+)\s*:/gi)].map((match) => `--${match[1]}`));
}

function checkImports(area, dir, otherDir, errors) {
  const files = walk(dir, ".js");
  for (const file of files) {
    const rel = path.relative(dir, file);
    const text = fs.readFileSync(file, "utf8");
    for (const spec of requiresOf(text)) {
      if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(file), spec);
        if (resolved.startsWith(dir + path.sep)) continue; // 自己区域内部
        if (resolved.startsWith(otherDir + path.sep)) {
          errors.push(`${area}/${rel} 不得 import 另一方（${spec}）`);
        } else {
          errors.push(`${area}/${rel} 不得 import 自己区域之外的文件（${spec}）；只能依赖注入的 ctx`);
        }
        continue;
      }
      if (!isBuiltin(spec)) {
        errors.push(`${area}/${rel} 只能依赖 Node 内置模块（${spec}）；界面能力由 ctx 注入`);
      }
    }
  }
}

function checkCss(area, dir, tokens, errors) {
  const files = walk(dir, ".css");
  for (const file of files) {
    const rel = path.relative(dir, file);
    const css = fs.readFileSync(file, "utf8");
    if (/:root\s*\{/.test(css)) errors.push(`${area}/${rel} 不得出现 :root 规则（调色板只在 src/tokens.css）`);
    const defined = definedTokens(css);
    if (defined.size > 0) {
      errors.push(`${area}/${rel} 不得自己定义变量（${[...defined].join(", ")}）；只在 src/tokens.css 定义`);
    }
    for (const match of css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/gi)) {
      const name = match[1];
      if (!tokens.has(name)) errors.push(`${area}/${rel} 使用了 tokens.css 里没有的变量 ${name}`);
    }
  }
}

/** 返回 { ok, errors }。errors 为空即边界成立。 */
function checkBoundary(cellDir) {
  const src = path.join(cellDir, "src");
  const shellDir = path.join(src, "shell");
  const stageDir = path.join(src, "stage");
  const errors = [];

  checkImports("shell", shellDir, stageDir, errors);
  checkImports("stage", stageDir, shellDir, errors);

  let tokens = new Set();
  try {
    tokens = definedTokens(fs.readFileSync(path.join(src, "tokens.css"), "utf8"));
  } catch {
    errors.push("缺少 src/tokens.css（调色板唯一来源）");
  }
  if (tokens.size > 0) {
    checkCss("shell", shellDir, tokens, errors);
    checkCss("stage", stageDir, tokens, errors);
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { checkBoundary, definedTokens };
