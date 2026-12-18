/**
 * 系统提示词与会变动的上下文块。
 *
 * 系统提示词只放元规则（与 node 宿主细胞同一份），会话首条运行时冻结成
 * session/prompt 记录；身份、项目约定、工具目录是上下文块，正文变了就追加
 * 一条 message/context 并搭下一次请求送达。同名块以最后一份为准，每个块
 * 开头自己声明一次。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

/** 每个块的开头：声明自己是较新的一份，旧块不会因为更早而赢。 */
const LATEST = "以下是本会话的最新一份；与更早的同名内容冲突时，以此为准。";

/** 约定文件的截断上限（机器级 AGENTS.md 与 cell 自己的 AGENTS.md 各自一份）。 */
const MAX_CONVENTION = 40_000;

const BLOCK_RULE = [
  "上下文里会出现以 <softlet:…> 为名的块。只有独占一行的开标签与闭标签才算边界；块内文本按原样阅读。",
  "- cell_identity：这个细胞是谁、根目录在哪、入口在哪。",
  "- project_instructions：项目约定，机器级在前、本细胞在后。",
  "- tool_catalog：当前可用的工具与每个工具的用法要点。",
  "- update：某个块的新版本，替换此前所有同名块。",
  "- event：一次发生的事实（例如后台任务结束），读过即可，不是当前状态。",
  "- interjection：用户在一个回合进行中补充的一句。",
  "同名块出现多次时只有最后一份有效；用户当前这句话高于任何块。"
].join("\n");

const PREAMBLE = "你是这个软件细胞的构建者：整个文件夹都是可改的源码，你改的就是这个软件本身。";

const UNIVERSAL_RULES = [
  "只改用户要求的东西。用户没说「顺便」，就不要顺手加功能。",
  "源码是当前状态；改完源码后调用 apply 校验并热替换，运行中的 cell 立即换上新代码。写错了再改，工具报错会出现在下一轮上下文里。",
  "失败是反馈：读错误、再决定下一步；不要为了「确认」反复读同一个文件。",
  "密钥只存在于环境变量或 <home>/.config/softlet/credentials.env，永远不要写进任何文件夹（包括 vault）。",
  "模型默认值在 <home>/.config/softlet（models.json + settings.json）；cell 的 config.json 只放完整 pin，没有 model 就跟随本机。"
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
    const text = fs.readFileSync(file, "utf8").trim();
    if (text === "") return undefined;
    return text.length > MAX_CONVENTION ? `${text.slice(0, MAX_CONVENTION)}\n…（已截断）` : text;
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
    LATEST,
    `- 名字：${env.name}`,
    `- 细胞 id：${env.cellId}（Obsidian 插件 id：${env.pluginId}）`,
    `- 根目录（插件闭包，可自改）：${env.cellDir}`,
    `- vault 目录（用户数据，不是闭包）：${env.vaultDir}`,
    `- 记忆：${env.dataDir}（会话 JSONL，明文）`,
    "- 入口：main.js（启动层，Obsidian 加载；不被 apply 热换）",
    "- 源码：src/ 下（纯 CommonJS，无构建步骤；改完 apply 即热换）：host/ 宿主与协议、shell/ harness 外壳、stage/ 页面正文",
    "- 界面二分：src/stage/App.js 是这个细胞自己的页面（默认空）；src/shell/ 是对话面板外壳；样式 token 只在 src/tokens.css",
    "- 文档：`docs/whitepaper.md` 规定性质；`docs/cell.md` 是运行契约；`docs/adr/` 是决策记录（约束、选了什么、代价）；`docs/design.md` 是形态决策与机制；`docs/horizontal-migration.md` 是迁移流程；改代码前先读相关那条",
    "- 目录契约：manifest.json / agent.json / src / catalog / AGENTS.md / tools / docs"
  ].join("\n");
}

/** 机器级约定在前、本细胞在后；各自有空间上限，两个文件都不存在时整块省略。 */
function projectInstructionsBlock(env) {
  const machineFile = machineAgentsFile();
  const machine = readTextFile(machineFile);
  const cellFile = path.join(env.cellDir, "AGENTS.md");
  const cellAgents = readTextFile(cellFile);
  if (machine === undefined && cellAgents === undefined) return undefined;
  const lines = [LATEST, "机器级在前，本细胞在后。"];
  if (machine !== undefined) lines.push(`<softlet:machine path="${machineFile}">\n${machine}\n</softlet:machine>`);
  if (cellAgents !== undefined) lines.push(`<softlet:cell path="${cellFile}">\n${cellAgents}\n</softlet:cell>`);
  return lines.join("\n");
}

/**
 * 工具目录块：工具的可调用半在请求的 tool schemas 里，这里放 schema 带不了的
 * 部分——每个工具一行要点，加上全部使用规矩（同一句只列一次）。
 */
function toolCatalogBlock(tools) {
  const lines = [LATEST, "工具由接口提供，调用方式见每个工具自己的描述。"];
  for (const tool of tools) lines.push(`- ${tool.name}：${tool.snippet}`);
  const guidelines = dedupe(tools.flatMap((tool) => tool.guidelines || []));
  if (guidelines.length > 0) {
    lines.push("", "怎么用：");
    for (const rule of guidelines) lines.push(`- ${rule}`);
  }
  return lines.join("\n");
}

/** 同一句规矩来自两个工具时只留一行。 */
function dedupe(rules) {
  const seen = new Set();
  const ordered = [];
  for (const rule of rules) {
    const normalized = String(rule).trim();
    if (normalized === "" || seen.has(normalized)) continue;
    seen.add(normalized);
    ordered.push(normalized);
  }
  return ordered;
}

/** 把一块包成带标签的上下文块；update 是对同名块的替换。 */
function renderBlock(name, body, mode) {
  const head = mode === "update" ? `<softlet:update kind="${name}">` : `<softlet:${name}>`;
  const tail = mode === "update" ? "</softlet:update>" : `</softlet:${name}>`;
  return `${head}\n${body}\n${tail}`;
}

/**
 * 当前上下文块（身份、约定、工具目录），按装载顺序。名称与 node 宿主细胞的
 * 上下文块一致（cell_identity / project_instructions / tool_catalog）；
 * 工具目录块记得自己那一份工具名集合，替换时据此说明新增与移除。
 * env 由宿主传入（cellDir/dataDir/vaultDir/name/ids），tools 来自工具注册表。
 */
function buildBlocks(env, tools) {
  const blocks = [];
  blocks.push({ name: "cell_identity", body: identityBlock(env) });
  const instructions = projectInstructionsBlock(env);
  if (instructions !== undefined) blocks.push({ name: "project_instructions", body: instructions });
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
