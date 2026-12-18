/**
 * 系统提示词与会变动的上下文块。
 *
 * 系统提示词只放元规则，会话首条运行时冻结成 session/prompt 记录；身份、项目约定、
 * 工具目录是上下文块，内容变了就追加一条 message/context 并搭下一次请求送达。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const BLOCK_RULE = [
  "上下文里会出现以 <softlet:…> 为名的块。只有独占一行的开标签与闭标签才算边界；块内文本按原样阅读。",
  "- cell_identity：这个细胞是谁、根目录与数据目录在哪、vault 在哪。",
  "- project_instructions：项目约定，机器级在前、本细胞在后。",
  "- tool_catalog：当前可用的工具与每个工具的用法要点。",
  "- update：某个块的新版本，替换此前所有同名块。",
  "- event：一次发生的事实（例如后台任务结束），读过即可，不是当前状态。",
  "- interjection：用户在一个回合进行中补充的一句。",
  "同名块出现多次时只有最后一份有效；用户当前这句话高于任何块。"
].join("\n");

const PREAMBLE = "你是这个软件细胞的构建者：整个插件文件夹都是可改的源码，你改的就是这个软件本身。";

const UNIVERSAL_RULES = [
  "只改用户要求的东西。用户没说「顺便」，就不要顺手加功能。",
  "源码是当前状态；改完源码后用 apply 让它生效：apply 校验源码并热替换正在运行的代码，下一步请求就能用上新工具。写错了再改，工具报错会出现在下一轮上下文里。",
  "失败是反馈：读错误、再决定下一步；不要为了「确认」反复读同一个文件。",
  "密钥只存在于环境变量或 <home>/.config/softlet/credentials.env，永远不要写进任何文件夹（包括 vault）。",
  "模型默认值在 <home>/.config/softlet（models.json + settings.json）；cell 的 config.json 只放完整 pin，没有 model 就跟随本机。",
  "界面二分：用户说「页面」指 src/stage/App.js 的正文（stage 视图），不是 shell 面板的 tab；stage 不放 harness 自述（名字、模型、工具、欢迎屏都属 shell/设置）；stage 与 shell 互不 import，样式只消费 src/tokens.css 的 --cell-* 变量。",
  "相对路径从插件根算起；vault 里的笔记是用户数据，不是闭包的一部分，改它之前先确认用户要的就是改笔记。",
  "记忆（会话、附件、日志）在 <vault>/.softlet/<plugin-id>/，被 git 与同步忽略；文件夹里的其他东西都是可复制的闭包源码。"
];

function buildSystemPrompt() {
  return [
    PREAMBLE,
    `<context_blocks>\n${BLOCK_RULE}\n</context_blocks>`,
    `<rules>\n${UNIVERSAL_RULES.map((rule) => `- ${rule}`).join("\n")}\n</rules>`
  ].join("\n\n");
}

function readTextFile(file) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text.trim();
  } catch {
    return undefined;
  }
}

function machineAgentsFile() {
  const override = process.env.SOFTLET_CONFIG_HOME;
  const home = typeof override === "string" && override !== "" ? override : path.join(os.homedir(), ".config", "softlet");
  return path.join(home, "AGENTS.md");
}

function identityBlock(env) {
  return [
    `- 名字：${env.name}`,
    `- 细胞 id：${env.cellId}（Obsidian 插件 id：${env.pluginId}）`,
    `- 根目录（插件闭包，可自改）：${env.cellDir}`,
    `- vault 目录（用户数据）：${env.vaultDir}`,
    `- 记忆目录：${env.dataDir}`,
    `- 入口：main.js（启动层，Obsidian 加载；不被 apply 热换）`,
    "- 源码：src/ 下（纯 CommonJS，无构建步骤；改完 apply 即热换）：host/ 宿主与协议、shell/ harness 外壳、stage/ 页面正文",
    "- 界面二分：src/stage/App.js 是这个细胞自己的页面（默认空）；src/shell/ 是对话面板外壳；样式 token 只在 src/tokens.css",
    "- 目录契约：manifest.json / agent.json / src / catalog / AGENTS.md / tools / docs"
  ].join("\n");
}

function projectInstructionsBlock(env) {
  const parts = [];
  const machine = readTextFile(machineAgentsFile());
  if (machine) parts.push(`<!-- 机器级：${machineAgentsFile()} -->\n${machine}`);
  const cellAgents = readTextFile(path.join(env.cellDir, "AGENTS.md"));
  if (cellAgents) parts.push(cellAgents);
  if (parts.length === 0) return undefined;
  return parts.join("\n\n");
}

function toolCatalogBlock(tools) {
  const lines = [];
  for (const tool of tools) {
    lines.push(`- ${tool.name}：${tool.snippet}`);
    for (const guideline of tool.guidelines || []) lines.push(`  - ${guideline}`);
  }
  lines.push("");
  lines.push("使用规矩：");
  lines.push("- 工具作用域：相对路径从插件根算起，绝对路径原样使用；vault 是用户数据，不是闭包。");
  lines.push("- shell 在插件根目录里跑命令，默认前台等 60 秒，超过转入后台并返回 job id；边界是 OS 权限。");
  lines.push("- job 的操作按 id 在宿主级名册上做，任务跨回合存在。");
  lines.push("- 改了 src/ 下源码之后必须调用 apply 才会进入正在运行的 cell；apply 失败（语法、边界、运行期自检）时旧代码继续服务。");
  return lines.join("\n");
}

/** 把一块包成带标签的上下文块；update 是对同名块的替换。 */
function renderBlock(name, body, mode) {
  const head = mode === "update" ? `<softlet:update kind="${name}">` : `<softlet:${name}>`;
  const tail = mode === "update" ? "</softlet:update>" : `</softlet:${name}>`;
  return `${head}\n${body}\n${tail}`;
}

/**
 * 当前上下文块（身份、约定、工具目录），按装载顺序。名称与 node 宿主细胞的
 * 上下文块一致（cell_identity / project_instructions / tool_catalog）。
 * env 由宿主传入（cellDir/dataDir/vaultDir/name/ids），tools 来自工具注册表。
 */
function buildBlocks(env, tools) {
  const blocks = [];
  blocks.push({ name: "cell_identity", body: identityBlock(env) });
  const instructions = projectInstructionsBlock(env);
  if (instructions) blocks.push({ name: "project_instructions", body: instructions });
  blocks.push({
    name: "tool_catalog",
    body: toolCatalogBlock(tools),
    names: tools.map((tool) => tool.name)
  });
  return blocks;
}

/** 块正文的摘要：块身份只看正文，不看标签。 */
function blockDigest(body) {
  return crypto.createHash("sha256").update(body).digest("hex");
}

module.exports = { buildSystemPrompt, buildBlocks, renderBlock, blockDigest };
