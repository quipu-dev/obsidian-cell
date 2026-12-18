/**
 * 页面正文（stage）：这个细胞自己的界面。
 *
 * 默认空着 —— 空着的正文才是可改的正文。不放 harness 的自述（名字、版本、使用说明、
 * 欢迎屏），那些属于 shell 与设置。agent 给这个 cell 长功能时改这里。
 *
 * 只通过注入的 ctx 访问宿主；不 import shell，不 import host 内部模块。
 */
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
  stage.appendChild(body);
  containerEl.appendChild(stage);
  return {
    unmount() {
      containerEl.empty();
    }
  };
}

module.exports = { mountStage };
