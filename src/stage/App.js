/**
 * 页面正文（stage）：这个细胞自己的界面。
 *
 * 默认空着 —— 空着的正文才是可改的正文。不放 harness 的自述（名字、版本、使用说明、
 * 欢迎屏），那些属于 shell 与设置。agent 给这个 cell 长功能时改这里。
 *
 * 只通过注入的 ctx 访问宿主；不 import shell，不 import host 内部模块。
 */
const fs = require("fs");
const path = require("path");

function countJsFiles(dir) {
  let count = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countJsFiles(full);
    else if (entry.isFile() && entry.name.endsWith(".js")) count += 1;
  }
  return count;
}

function mountStage(ctx) {
  const { containerEl } = ctx;
  ctx.loadCss("src/tokens.css");
  ctx.loadCss("src/stage/stage.css");
  containerEl.empty();
  containerEl.addClass("softlet-cell-root");
  const stage = document.createElement("div");
  stage.className = "cell-stage";
  const body = document.createElement("div");
  body.className = "cell-stage-body";
  const cellDir = ctx.cell && ctx.cell.env && ctx.cell.env.cellDir;
  const count = cellDir ? countJsFiles(path.join(cellDir, "src")) : 0;
  const line = document.createElement("p");
  line.textContent = `vault-cell 的页面 · src/ 下 .js 文件：${count}`;
  body.appendChild(line);
  stage.appendChild(body);
  containerEl.appendChild(stage);
  return {
    unmount() {
      containerEl.empty();
    }
  };
}

module.exports = { mountStage };
