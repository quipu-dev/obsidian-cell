/**
 * 模型请求：OpenAI 兼容的 chat/completions 流式客户端。
 * 自己拼 SSE 解析，不依赖 SDK —— 插件闭包里没有 node_modules，也不该有。
 */
const crypto = require("crypto");
const http = require("http");
const https = require("https");

/**
 * 用 Node 的 http/https 发请求，不走渲染进程的 fetch：
 * 后者的 CORS 策略会把第三方模型端点挡在 preflight 之外（app://obsidian.md 没有来源头）。
 */
function requestStream({ url, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const client = target.protocol === "http:" ? http : https;
    const request = client.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === "http:" ? 80 : 443),
        path: `${target.pathname}${target.search}`,
        method: "POST",
        headers: { ...headers, "content-length": Buffer.byteLength(body) }
      },
      (response) => {
        const status = response.statusCode || 0;
        if (status >= 200 && status < 300) {
          resolve(response);
          return;
        }
        let detail = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { detail += chunk; });
        response.on("end", () => {
          const error = new Error(`HTTP ${status}: ${detail.slice(0, 600)}`);
          if (status === 400 || status === 401 || status === 403 || status === 404) error.retryable = false;
          reject(error);
        });
        response.on("error", reject);
      }
    );
    request.on("error", reject);
    if (signal) {
      if (signal.aborted) {
        const error = new Error("aborted");
        error.name = "AbortError";
        request.destroy(error);
        reject(error);
        return;
      }
      signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        request.destroy(error);
      }, { once: true });
    }
    request.end(body);
  });
}

function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

/**
 * 历史思考回传：V4 系模型（含未列出的 id）要求每条 assistant 消息都带
 * `reasoning_content`，没有思考时给空串；旧系（deepseek-chat / reasoner / v1–v3）
 * 只回传最后一条 user 之后的思考（同一回合的工具循环）。判定与
 * `@ai-sdk/deepseek` 的 assistantHistory 同一份规则。
 */
const LEGACY_DEEPSEEK = /(^|[\/.])deepseek-(?:chat|reasoner|v[1-3](?:\.\d+)?)(?=[-\/:.]|$)/;

function keepsAssistantHistory(model) {
  return typeof model !== "string" || model === "" || !LEGACY_DEEPSEEK.test(model);
}

function wireMessages(system, messages, model) {
  const out = [{ role: "system", content: system }];
  const fullHistory = keepsAssistantHistory(model);
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") {
      lastUser = i;
      break;
    }
  }
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === "user") {
      out.push({ role: "user", content: message.content });
    } else if (message.role === "assistant") {
      const wire = { role: "assistant", content: message.content || "" };
      const reasoning = typeof message.reasoning === "string" ? message.reasoning : "";
      if (fullHistory) wire.reasoning_content = reasoning;
      else if (index > lastUser && reasoning !== "") wire.reasoning_content = reasoning;
      if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
        wire.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) }
        }));
      }
      out.push(wire);
    } else if (message.role === "tool") {
      out.push({ role: "tool", tool_call_id: message.toolCallId, content: message.content });
    }
  }
  return out;
}

function errorMessageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 发一次流式请求。onDelta 收到 {type:"text"|"thinking", text}。
 * 返回 {text, reasoning, toolCalls, usage, finishReason}；abort 时抛 name=AbortError。
 */
async function streamChat(options) {
  const { profile, apiKey, sessionId, system, messages, tools, signal, onDelta } = options;
  const body = {
    model: profile.model,
    messages: wireMessages(system, messages, profile.model),
    stream: true,
    stream_options: { include_usage: true }
  };
  const wireTools = (tools || []).map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters }
  }));
  if (wireTools.length > 0) {
    body.tools = wireTools;
    body.tool_choice = "auto";
  }
  if (typeof profile.temperature === "number") body.temperature = profile.temperature;
  if (typeof profile.maxOutputTokens === "number") body.max_tokens = profile.maxOutputTokens;
  const thinking = profile.reasoning === "on" ? "enabled" : profile.reasoning === "off" ? "disabled" : undefined;
  if (thinking !== undefined) body.thinking = { type: thinking };
  if (profile.reasoning === "on" && profile.reasoningEffort !== undefined) body.reasoning_effort = profile.reasoningEffort;

  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`
  };
  if (profile.sessionHeader && sessionId) headers[profile.sessionHeader] = sessionId;

  const url = `${profile.baseURL.replace(/\/+$/, "")}/chat/completions`;
  const maxAttempts = 2;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let sawOutput = false;
    try {
      const response = await requestStream({
        url,
        headers,
        body: JSON.stringify(body),
        signal
      });

      let text = "";
      let reasoning = "";
      let finishReason;
      let usage;
      const calls = new Map();
      let buffer = "";

      const handleChunk = (payload) => {
        if (payload.error) {
          const error = new Error(payload.error.message || JSON.stringify(payload.error));
          error.retryable = false;
          throw error;
        }
        if (payload.usage) {
          usage = {
            inputTokens: payload.usage.prompt_tokens ?? 0,
            outputTokens: payload.usage.completion_tokens ?? 0,
            totalTokens: payload.usage.total_tokens ?? 0,
            ...(payload.usage.prompt_cache_hit_tokens === undefined ? {} : { cacheReadTokens: payload.usage.prompt_cache_hit_tokens }),
            ...(payload.usage.completion_tokens_details?.reasoning_tokens === undefined
              ? {}
              : { reasoningTokens: payload.usage.completion_tokens_details.reasoning_tokens })
          };
        }
        const choice = payload.choices && payload.choices[0];
        if (!choice) return;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta || {};
        const piece = delta.content;
        if (typeof piece === "string" && piece !== "") {
          sawOutput = true;
          text += piece;
          if (onDelta) onDelta({ type: "text", text: piece });
        }
        const thought = delta.reasoning_content ?? delta.reasoning;
        if (typeof thought === "string" && thought !== "") {
          sawOutput = true;
          reasoning += thought;
          if (onDelta) onDelta({ type: "thinking", text: thought });
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const entry of delta.tool_calls) {
            sawOutput = true;
            const index = typeof entry.index === "number" ? entry.index : 0;
            let slot = calls.get(index);
            if (!slot) {
              slot = { id: entry.id || randomId("call"), name: "", arguments: "" };
              calls.set(index, slot);
            }
            if (entry.id) slot.id = entry.id;
            if (entry.function?.name) slot.name += entry.function.name;
            if (entry.function?.arguments) slot.arguments += entry.function.arguments;
          }
        }
      };

      response.setEncoding("utf8");
      for await (const chunk of response) {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line === "" || !line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          let payload;
          try {
            payload = JSON.parse(data);
          } catch {
            continue;
          }
          handleChunk(payload);
        }
      }
      const tail = buffer.trim();
      if (tail.startsWith("data:")) {
        const data = tail.slice(5).trim();
        if (data !== "[DONE]") {
          try { handleChunk(JSON.parse(data)); } catch { /* ignore malformed tail */ }
        }
      }

      const toolCalls = [...calls.values()].map((call) => {
        let args = {};
        try {
          args = call.arguments && call.arguments.trim() !== "" ? JSON.parse(call.arguments) : {};
          if (args === null || typeof args !== "object" || Array.isArray(args)) args = {};
        } catch {
          args = { __raw: call.arguments };
        }
        return { id: call.id, name: call.name, arguments: args };
      });
      return { text, reasoning, toolCalls, usage, finishReason };
    } catch (error) {
      lastError = error;
      const aborted = error && error.name === "AbortError";
      if (aborted) throw error;
      if (sawOutput || error.retryable === false || attempt >= maxAttempts) throw error;
    }
  }
  throw lastError || new Error("模型请求失败");
}

module.exports = { streamChat, wireMessages, errorMessageOf, randomId };
