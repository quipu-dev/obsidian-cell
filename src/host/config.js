/**
 * 模型配置解析：完全复用 softlet 机器级配置的形状。
 *
 *   <home>/.config/softlet/models.json     服务目录（providers.* 的 baseURL / apiKeyEnv / models）
 *   <home>/.config/softlet/settings.json   机器默认（defaultProvider / defaultModel / defaultThinkingLevel）
 *   <home>/.config/softlet/credentials.env  密钥（也读同名环境变量）
 *   <cell>/config.json                    可选：本 cell 的完整 model pin（本地，gitignored）
 *
 * 解析顺序：代码默认 ← 机器默认 ← cell pin。settings.json 存在但选不到时 fail closed，
 * 不静默回落到官方端点。密钥只按 profile 的 apiKeyEnv 取，官方端点没写 apiKeyEnv 时用旧名字。
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const OFFICIAL_URL = "https://api.deepseek.com";
const DEFAULT_PROFILE = {
  provider: "official",
  baseURL: OFFICIAL_URL,
  model: "deepseek-flash",
  reasoning: "auto"
};
const LEVELS = ["auto", "off", "low", "medium", "high", "max"];
const EFFORTS = ["low", "medium", "high", "max"];

function configHome() {
  const override = process.env.SOFTLET_CONFIG_HOME;
  if (typeof override === "string" && override !== "") return override;
  return path.join(os.homedir(), ".config", "softlet");
}

function credentialsFile(home) {
  const override = process.env.SOFTLET_CREDENTIALS;
  if (typeof override === "string" && override !== "") return override;
  return path.join(home, "credentials.env");
}

function readJson(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return { ok: false, missing: true };
    return { ok: false, missing: false, error: String(error && error.message || error) };
  }
  try {
    const value = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, missing: false, error: "不是 JSON 对象" };
    }
    return { ok: true, value };
  } catch (error) {
    return { ok: false, missing: false, error: "JSON 解析失败：" + String(error && error.message || error) };
  }
}

function trimmed(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function validBaseURL(value) {
  if (typeof value !== "string") return undefined;
  const baseURL = value.trim().replace(/\/+$/, "");
  if (baseURL === "") return undefined;
  try {
    const url = new URL(baseURL);
    return url.protocol === "http:" || url.protocol === "https:" ? baseURL : undefined;
  } catch {
    return undefined;
  }
}

function readCatalog(home) {
  const file = path.join(home, "models.json");
  const read = readJson(file);
  if (!read.ok) return { providers: [], errors: read.missing ? [] : ["models.json: " + (read.error || "读取失败")] };
  const providersRaw = read.value.providers;
  if (providersRaw === null || typeof providersRaw !== "object" || Array.isArray(providersRaw)) {
    return { providers: [], errors: ["models.json: providers 必须是对象"] };
  }
  const errors = [];
  const providers = [];
  for (const [id, raw] of Object.entries(providersRaw)) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) { errors.push(`models.json: provider id ${JSON.stringify(id)} 不合法`); continue; }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) { errors.push(`models.json: providers.${id} 必须是对象`); continue; }
    const baseURL = validBaseURL(raw.baseURL);
    if (baseURL === undefined) { errors.push(`models.json: providers.${id}.baseURL 不是合法的 http(s) URL`); continue; }
    const apiKeyEnv = trimmed(raw.apiKeyEnv);
    if (apiKeyEnv === undefined || !/^[A-Z][A-Z0-9_]{0,127}$/.test(apiKeyEnv)) {
      errors.push(`models.json: providers.${id}.apiKeyEnv 必须是形如 TENCENT_TOKENHUB_API_KEY 的变量名`);
      continue;
    }
    const sessionHeader = trimmed(raw.sessionHeader);
    const models = [];
    if (!Array.isArray(raw.models) || raw.models.length === 0) { errors.push(`models.json: providers.${id}.models 必须是非空数组`); continue; }
    for (const entry of raw.models) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) { errors.push(`models.json: providers.${id}.models 里有一项不是对象`); continue; }
      const modelId = trimmed(entry.id);
      if (modelId === undefined || modelId.length > 128) { errors.push(`models.json: providers.${id} 里有一个 model id 缺失或太长`); continue; }
      models.push({
        id: modelId,
        ...(typeof entry.name === "string" ? { name: entry.name } : {}),
        ...(typeof entry.reasoning === "boolean" ? { reasoning: entry.reasoning } : {}),
        ...(Array.isArray(entry.inputModalities) && entry.inputModalities.length ? { inputModalities: entry.inputModalities } : {}),
        ...(typeof entry.contextWindow === "number" && Number.isFinite(entry.contextWindow) ? { contextWindow: entry.contextWindow } : {}),
        ...(typeof entry.maxOutputTokens === "number" && Number.isFinite(entry.maxOutputTokens) ? { maxOutputTokens: entry.maxOutputTokens } : {})
      });
    }
    if (models.length === 0) continue;
    providers.push({
      id,
      ...(typeof raw.name === "string" ? { name: raw.name } : {}),
      baseURL,
      apiKeyEnv,
      ...(sessionHeader === undefined ? {} : { sessionHeader }),
      models
    });
  }
  return { providers, errors };
}

function readSettings(home) {
  const file = path.join(home, "settings.json");
  const read = readJson(file);
  if (!read.ok) return read.missing ? {} : { error: "settings.json: " + (read.error || "读取失败") };
  const provider = trimmed(read.value.defaultProvider);
  const model = trimmed(read.value.defaultModel);
  if (provider === undefined) return { error: "settings.json: defaultProvider 缺失" };
  if (model === undefined) return { error: "settings.json: defaultModel 缺失" };
  const level = read.value.defaultThinkingLevel;
  if (level !== undefined && !LEVELS.includes(level)) {
    return { error: "settings.json: defaultThinkingLevel 必须是 auto/off/low/medium/high/max" };
  }
  return { settings: { defaultProvider: provider, defaultModel: model, ...(level === undefined ? {} : { defaultThinkingLevel: level }) } };
}

function buildProfile(provider, model, level = "auto") {
  const effort = EFFORTS.includes(level) ? level : undefined;
  const reasoning = model.reasoning === false ? "auto" : level === "off" ? "off" : effort === undefined ? "auto" : "on";
  return {
    provider: provider.id,
    baseURL: provider.baseURL,
    model: model.id,
    reasoning,
    ...(effort !== undefined && reasoning === "on" ? { reasoningEffort: effort } : {}),
    apiKeyEnv: provider.apiKeyEnv,
    ...(provider.sessionHeader ? { sessionHeader: provider.sessionHeader } : {}),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model.maxOutputTokens ? { maxOutputTokens: model.maxOutputTokens } : {}),
    ...(model.inputModalities ? { inputModalities: model.inputModalities } : {})
  };
}

function readMachineDefault(home) {
  const settingsRead = readSettings(home);
  if (settingsRead.error !== undefined) return { error: settingsRead.error };
  if (settingsRead.settings === undefined) return {};
  const catalog = readCatalog(home);
  const { defaultProvider, defaultModel, defaultThinkingLevel } = settingsRead.settings;
  const provider = catalog.providers.find((entry) => entry.id === defaultProvider);
  if (provider === undefined) {
    return { settings: settingsRead.settings, error: `models.json 里没有 provider ${defaultProvider}` };
  }
  const model = provider.models.find((entry) => entry.id === defaultModel);
  if (model === undefined) {
    return { settings: settingsRead.settings, error: `provider ${provider.id} 里没有 model ${defaultModel}` };
  }
  return { profile: buildProfile(provider, model, defaultThinkingLevel || "auto"), settings: settingsRead.settings };
}

function parseProfile(pinned) {
  if (typeof pinned.provider !== "string" || typeof pinned.baseURL !== "string" || typeof pinned.model !== "string") {
    return { ok: false, error: "config.json 的 model 不是完整 profile：需要 provider、baseURL 和 model" };
  }
  const baseURL = validBaseURL(pinned.baseURL);
  if (baseURL === undefined) return { ok: false, error: "config.json 的 model.baseURL 不是合法的 http(s) URL" };
  const reasoning = pinned.reasoning === undefined ? "auto" : pinned.reasoning;
  if (reasoning !== "auto" && reasoning !== "on" && reasoning !== "off") return { ok: false, error: "model.reasoning 必须是 auto/on/off" };
  const effort = pinned.reasoningEffort;
  if (effort !== undefined && !EFFORTS.includes(effort)) return { ok: false, error: "model.reasoningEffort 必须是 low/medium/high/max" };
  return {
    ok: true,
    profile: {
      provider: pinned.provider.trim(),
      baseURL,
      model: pinned.model.trim(),
      reasoning,
      ...(typeof pinned.apiKeyEnv === "string" && pinned.apiKeyEnv.trim() !== "" ? { apiKeyEnv: pinned.apiKeyEnv.trim() } : {}),
      ...(typeof pinned.sessionHeader === "string" && pinned.sessionHeader.trim() !== "" ? { sessionHeader: pinned.sessionHeader.trim() } : {}),
      ...(effort ? { reasoningEffort: effort } : {}),
      ...(typeof pinned.temperature === "number" ? { temperature: pinned.temperature } : {}),
      ...(typeof pinned.maxOutputTokens === "number" ? { maxOutputTokens: pinned.maxOutputTokens } : {}),
      ...(typeof pinned.contextWindow === "number" ? { contextWindow: pinned.contextWindow } : {}),
      ...(Array.isArray(pinned.inputModalities) && pinned.inputModalities.length > 0 ? { inputModalities: pinned.inputModalities } : {})
    }
  };
}

function resolveProfile(cellDir) {
  const home = configHome();
  const cellConfig = readJson(path.join(cellDir, "config.json"));
  const pinned = cellConfig.ok ? cellConfig.value.model : undefined;
  if (pinned !== undefined && pinned !== null && typeof pinned === "object" && !Array.isArray(pinned)) {
    const parsed = parseProfile(pinned);
    if (!parsed.ok) return { profile: DEFAULT_PROFILE, source: "code", error: parsed.error };
    return { profile: parsed.profile, source: "cell" };
  }
  const machine = readMachineDefault(home);
  if (machine.error !== undefined) return { profile: DEFAULT_PROFILE, source: "code", error: machine.error };
  if (machine.profile !== undefined) return { profile: machine.profile, source: "machine" };
  return { profile: DEFAULT_PROFILE, source: "code" };
}

function credentialName(profile) {
  if (typeof profile.apiKeyEnv === "string" && profile.apiKeyEnv !== "") return profile.apiKeyEnv;
  return profile.baseURL.replace(/\/+$/, "") === OFFICIAL_URL ? "DEEPSEEK_API_KEY" : undefined;
}

function readCredentialFile(file) {
  const values = new Map();
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return values; }
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (t === "" || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i <= 0) continue;
    const name = t.slice(0, i).trim();
    const value = t.slice(i + 1).trim();
    if (name !== "" && value !== "") values.set(name, value);
  }
  return values;
}

function resolveCredential(profile) {
  const name = credentialName(profile);
  if (name === undefined) return { status: "missing", message: "非官方端点必须声明 apiKeyEnv（密钥变量名）" };
  const fromEnv = process.env[name];
  if (typeof fromEnv === "string" && fromEnv !== "") return { status: "configured", source: "env", name, value: fromEnv };
  const file = credentialsFile(configHome());
  const fromFile = readCredentialFile(file).get(name);
  if (fromFile !== undefined) return { status: "configured", source: "file", name, value: fromFile };
  return { status: "missing", name, message: `缺少密钥 ${name}（可写入 ${file}，或导出同名环境变量）` };
}

// ---------- 模型设置的读取与写回（设置页用） ----------

function writeJsonAtomic(file, value) {
  const fs2 = require("fs");
  const path2 = require("path");
  fs2.mkdirSync(path2.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs2.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs2.renameSync(tmp, file);
}

function readCellConfigValue(cellDir) {
  const read = readJson(path.join(cellDir, "config.json"));
  return read.ok ? read.value : {};
}

function patchCellConfig(cellDir, patch) {
  const next = patch({ ...readCellConfigValue(cellDir) });
  writeJsonAtomic(path.join(cellDir, "config.json"), next);
}

function pickChoice(choice, catalog) {
  const provider = catalog.providers.find((entry) => entry.id === choice.provider);
  if (!provider) return { ok: false, errors: [`models.json 里没有 provider ${String(choice.provider)}`] };
  const model = provider.models.find((entry) => entry.id === choice.model);
  if (!model) return { ok: false, errors: [`provider ${provider.id} 里没有 model ${String(choice.model)}`] };
  const level = choice.thinkingLevel === undefined ? "auto" : choice.thinkingLevel;
  if (!LEVELS.includes(level)) return { ok: false, errors: ["thinkingLevel 必须是 auto/off/low/medium/high/max"] };
  return { ok: true, profile: buildProfile(provider, model, level) };
}

/** 设置页要的目录与当前状态（provider/model 列表、机器默认、cell pin）。 */
function catalogForUi({ cellDir }) {
  const home = configHome();
  const catalog = readCatalog(home);
  const settingsRead = readSettings(home);
  const cellConfig = readJson(path.join(cellDir, "config.json"));
  const pinned = cellConfig.ok && cellConfig.value.model !== null && typeof cellConfig.value.model === "object" && !Array.isArray(cellConfig.value.model)
    ? cellConfig.value.model
    : null;
  return {
    home,
    providers: catalog.providers.map((provider) => ({
      id: provider.id,
      name: provider.name || provider.id,
      models: provider.models.map((model) => ({
        id: model.id,
        name: model.name || model.id,
        reasoning: model.reasoning !== false
      }))
    })),
    errors: catalog.errors,
    machineDefault: settingsRead.settings
      ? {
          provider: settingsRead.settings.defaultProvider,
          model: settingsRead.settings.defaultModel,
          thinkingLevel: settingsRead.settings.defaultThinkingLevel || "auto"
        }
      : null,
    settingsError: settingsRead.error,
    cellPin: pinned
      ? {
          provider: pinned.provider,
          model: pinned.model,
          reasoning: pinned.reasoning,
          reasoningEffort: pinned.reasoningEffort,
          baseURL: pinned.baseURL
        }
      : null
  };
}

/** 给本 cell 写完整 model pin（config.json 的 model）；失败返回 {ok:false, errors}。 */
function writeCellModelPin(cellDir, choice) {
  const home = configHome();
  const catalog = readCatalog(home);
  const picked = pickChoice(choice, catalog);
  if (!picked.ok) return picked;
  const parsed = parseProfile(picked.profile);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  patchCellConfig(cellDir, (config) => ({ ...config, model: parsed.profile }));
  return { ok: true, profile: parsed.profile };
}

/** 删掉本 cell 的 pin，恢复跟随机器默认。 */
function clearCellModelPin(cellDir) {
  patchCellConfig(cellDir, (config) => {
    const next = { ...config };
    delete next.model;
    return next;
  });
  return { ok: true };
}

/** 写机器默认（settings.json，影响所有跟随默认的 cell）。 */
function writeMachineSettings(choice) {
  const home = configHome();
  const catalog = readCatalog(home);
  const picked = pickChoice(choice, catalog);
  if (!picked.ok) return picked;
  const file = path.join(home, "settings.json");
  const read = readJson(file);
  const next = read.ok ? { ...read.value } : {};
  next.defaultProvider = choice.provider;
  next.defaultModel = choice.model;
  next.defaultThinkingLevel = choice.thinkingLevel === undefined ? "auto" : choice.thinkingLevel;
  writeJsonAtomic(file, next);
  return { ok: true, profile: picked.profile };
}

module.exports = {
  configHome,
  resolveProfile,
  resolveCredential,
  DEFAULT_PROFILE,
  readJson,
  catalogForUi,
  writeCellModelPin,
  clearCellModelPin,
  writeMachineSettings
};
