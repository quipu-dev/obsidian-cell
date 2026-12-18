/**
 * 用量投影：纯函数，供对话底栏与设置页使用。
 *
 * 每次模型调用写一条 usage 记录（`{input, output, total, cacheRead?, reasoning?, model}`）；
 * 一个回合有多次调用，每次都重发整段提示，所以值得看的是累计值：
 *   - 累计：全部输入 + 输出；
 *   - 缓存：缓存读取 / 全部输入（命中率）；
 *   - 上下文：最新一次请求的输入，占窗口的比例。
 * 缓存桶是可选的：只在带桶的调用上求和，不与没报桶的调用混算。
 */

function emptyTotals() {
  return {
    calls: 0,
    prompt: 0,
    output: 0,
    reasoning: 0,
    total: 0,
    cachedCalls: 0,
    uncached: 0,
    cacheRead: 0,
    cacheWrite: 0
  };
}

/** 一条记录对应的用量样本；不是 usage 记录就返回 undefined。 */
function sampleOf(record) {
  if (record.type !== "usage" || !record.data || typeof record.data !== "object") return undefined;
  const data = record.data;
  return {
    inputTokens: typeof data.input === "number" ? data.input : 0,
    outputTokens: typeof data.output === "number" ? data.output : 0,
    reasoningTokens: typeof data.reasoning === "number" ? data.reasoning : 0,
    ...(typeof data.cacheRead === "number" ? { cacheReadTokens: data.cacheRead } : {}),
    ...(typeof data.cacheWrite === "number" ? { cacheWriteTokens: data.cacheWrite } : {}),
    ...(typeof data.uncached === "number" ? { uncachedTokens: data.uncached } : {})
  };
}

function hasCache(sample) {
  return (
    sample.cacheReadTokens !== undefined ||
    sample.cacheWriteTokens !== undefined ||
    sample.uncachedTokens !== undefined
  );
}

function uncachedOf(sample) {
  if (sample.uncachedTokens !== undefined) return sample.uncachedTokens;
  return Math.max(0, (sample.inputTokens ?? 0) - (sample.cacheReadTokens ?? 0) - (sample.cacheWriteTokens ?? 0));
}

/** 从记录流里所有 usage 记录折叠出累计读数。 */
function usageTotals(records) {
  const totals = emptyTotals();
  for (const record of records) {
    const sample = sampleOf(record);
    if (sample === undefined) continue;
    totals.calls += 1;
    totals.prompt += sample.inputTokens;
    totals.output += sample.outputTokens;
    totals.reasoning += sample.reasoningTokens;
    if (!hasCache(sample)) continue;
    totals.cachedCalls += 1;
    totals.uncached += uncachedOf(sample);
    totals.cacheRead += sample.cacheReadTokens ?? 0;
    totals.cacheWrite += sample.cacheWriteTokens ?? 0;
  }
  totals.total = totals.prompt + totals.output;
  return totals;
}

/** 缓存命中率（0-100），没有带桶的调用时为 undefined。 */
function cacheHitRate(totals) {
  if (totals.cachedCalls === 0) return undefined;
  const prompt = totals.uncached + totals.cacheRead + totals.cacheWrite;
  if (prompt === 0) return undefined;
  const rate = (totals.cacheRead / prompt) * 100;
  return rate >= 100 ? 100 : Math.floor(rate * 10) / 10;
}

/** 最新一次请求的上下文占用。 */
function contextUsage(records, window) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const sample = sampleOf(records[i]);
    if (sample === undefined) continue;
    const used = sample.inputTokens;
    if (window === undefined || window <= 0) return { used };
    return { used, window, percent: Math.min(100, Math.round((used / window) * 1000) / 10) };
  }
  return undefined;
}

/** 517 / 12.2K / 1.2M —— 底栏用的紧凑写法。 */
function formatTokens(value) {
  if (value < 1000) return String(value);
  if (value < 1_000_000) {
    const rounded = trim(value / 1000);
    return rounded === "1000" ? "1M" : `${rounded}K`;
  }
  return `${trim(value / 1_000_000)}M`;
}

function trim(value) {
  return value >= 100 ? String(Math.round(value)) : String(Math.round(value * 10) / 10);
}

/** 精确数字，千位分组，供展开明细。 */
function formatExact(value) {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** 浮球/底栏短读数：占窗口百分比或 token 数。 */
function contextReadout(context) {
  if (!context) return "—";
  if (context.percent === undefined) return formatTokens(context.used);
  return `${context.percent}%`;
}

module.exports = {
  emptyTotals,
  usageTotals,
  cacheHitRate,
  contextUsage,
  contextReadout,
  formatTokens,
  formatExact
};
