import { TOOL_RUN_DEFINITION } from "../tool-search.js";
import type {
  AgentTool,
  AssistantMessage,
  AssistantStreamEvent,
  Message,
  ModelProvider,
  ModelRequest,
  StopReason,
  TextContent,
  ThinkingContent,
  ToolCall,
  Usage,
} from "../types.js";
import { DEFAULT_ANTHROPIC_MODEL } from "./anthropic.js";

export type ProviderId = "anthropic" | "openrouter" | "openai" | "gemini" | "custom";

export const PROVIDER_IDS: readonly ProviderId[] = [
  "anthropic",
  "openrouter",
  "openai",
  "gemini",
  "custom",
];

export interface ProviderPreset {
  id: ProviderId;
  label: string;
  defaultModel: string;
  baseUrl: string;
  envVars: readonly string[];
  keyUrl?: string;
}

export const PROVIDER_PRESETS: Record<ProviderId, ProviderPreset> = {
  anthropic: {
    id: "anthropic",
    label: "Claude (Anthropic)",
    defaultModel: DEFAULT_ANTHROPIC_MODEL,
    baseUrl: "https://api.anthropic.com",
    envVars: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
    keyUrl: "https://platform.claude.com/keys/api-keys",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    defaultModel: "anthropic/claude-sonnet-4.5",
    baseUrl: "https://openrouter.ai/api/v1",
    envVars: ["OPENROUTER_API_KEY"],
    keyUrl: "https://openrouter.ai/keys",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-4.1",
    baseUrl: "https://api.openai.com/v1",
    envVars: ["OPENAI_API_KEY"],
    keyUrl: "https://platform.openai.com/api-keys",
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    defaultModel: "gemini-2.5-pro",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    keyUrl: "https://aistudio.google.com/apikey",
  },
  custom: {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    defaultModel: "gpt-4.1",
    baseUrl: "http://localhost:11434/v1",
    envVars: ["DIATOMIC_API_KEY", "OPENAI_API_KEY"],
  },
};

export interface OpenAICompatibleProviderOptions {
  /** Provider name reported on AssistantMessage, e.g. "openrouter", "openai", "gemini", "custom". */
  name?: string;
  /** API base URL without trailing `/chat/completions`, e.g. "https://openrouter.ai/api/v1". */
  baseUrl: string;
  /** Model identifier, e.g. "anthropic/claude-sonnet-4.5", "gpt-4.1", "gemini-2.5-pro". */
  model: string;
  /** Bearer API key. Optional for local OpenAI-compatible servers such as Ollama. */
  apiKey?: string;
  /** Extra HTTP headers to send with every request. */
  headers?: Record<string, string>;
  maxTokens?: number;
  /** Custom fetch implementation (for tests). */
  fetch?: typeof globalThis.fetch;
}

export interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
    extra_content?: Record<string, unknown>;
    thought_signature?: string;
  }>;
  tool_call_id?: string;
}

export interface OpenAITool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: AgentTool["parameters"];
  };
}

interface StreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
        extra_content?: Record<string, unknown>;
        thought_signature?: string;
      }>;
    };
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string };
        extra_content?: Record<string, unknown>;
        thought_signature?: string;
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  };
  error?: { message?: string };
}

/**
 * Any OpenAI-compatible Chat Completions API (OpenRouter, OpenAI, Google Gemini's OpenAI
 * endpoint, Ollama, LiteLLM, Groq, etc.), streamed over SSE with native `fetch`.
 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly name: string;
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly headers: Record<string, string>;
  private readonly maxTokens: number | undefined;
  private readonly fetchFn: typeof globalThis.fetch;

  constructor(options: OpenAICompatibleProviderOptions) {
    this.name = options.name ?? "openai-compatible";
    this.model = options.model;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.headers = { ...options.headers };
    this.maxTokens = options.maxTokens;
    this.fetchFn = options.fetch ?? globalThis.fetch;
  }

  async stream(
    request: ModelRequest,
    onEvent: (event: AssistantStreamEvent) => void,
  ): Promise<AssistantMessage> {
    const { signal } = request;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...this.headers,
    };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    if (this.baseUrl.includes("openrouter.ai")) {
      headers["HTTP-Referer"] ??= "https://diatomic.app";
      headers["X-Title"] ??= "Diatomic";
    }

    const body: Record<string, unknown> = {
      model: this.model,
      messages: toOpenAIMessages(request.systemPrompt, request.messages),
      stream: true,
      stream_options: { include_usage: true },
    };
    // OpenAI and Gemini cache a repeated prefix by themselves. Claude only does when asked, and
    // OpenRouter passes this on to it: https://openrouter.ai/docs/guides/best-practices/prompt-caching
    if (this.baseUrl.includes("openrouter.ai") && /^~?anthropic\//.test(this.model))
      body.cache_control = { type: "ephemeral" };
    if (this.maxTokens !== undefined) body.max_tokens = this.maxTokens;
    if (request.tools.length > 0) body.tools = toOpenAITools(request.tools);

    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) return this.failed("aborted", "Request aborted");
      return this.failed("error", describeNetworkError(this.name, error));
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return this.failed("error", describeHttpError(this.name, res.status, text));
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") && contentType.includes("application/json")) {
      try {
        const json = (await res.json()) as StreamChunk;
        return this.fromNonStreaming(json, onEvent);
      } catch (error) {
        return this.failed("error", describeNetworkError(this.name, error));
      }
    }

    if (!res.body) {
      return this.failed("error", `${this.name} returned an empty response body.`);
    }

    let text = "";
    let thinking = "";
    let finishReason: string | null = null;
    const usage: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const pendingCalls = new Map<
      number,
      {
        id: string;
        name: string;
        rawArgs: string;
        started: boolean;
        extraContent?: Record<string, unknown>;
        thoughtSignature?: string;
      }
    >();

    try {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let chunk: StreamChunk;
          try {
            chunk = JSON.parse(payload) as StreamChunk;
          } catch {
            continue;
          }
          if (chunk.error?.message) {
            return this.failed("error", chunk.error.message);
          }
          if (chunk.usage) applyUsage(usage, chunk.usage);
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta;
          if (!delta) continue;

          const reasoningDelta = delta.reasoning_content ?? delta.reasoning;
          if (reasoningDelta) {
            thinking += reasoningDelta;
            onEvent({ type: "thinking_delta", delta: reasoningDelta });
          }
          if (delta.content) {
            text += delta.content;
            onEvent({ type: "text_delta", delta: delta.content });
          }
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              let entry = pendingCalls.get(idx);
              if (!entry) {
                entry = { id: tc.id ?? `call_${idx}`, name: "", rawArgs: "", started: false };
                pendingCalls.set(idx, entry);
              }
              if (tc.id) entry.id = tc.id;
              if (tc.function?.name) entry.name += tc.function.name;
              if (tc.function?.arguments) entry.rawArgs += tc.function.arguments;
              if (tc.extra_content) {
                entry.extraContent = entry.extraContent
                  ? { ...entry.extraContent, ...tc.extra_content }
                  : { ...tc.extra_content };
              }
              if (tc.thought_signature) entry.thoughtSignature = tc.thought_signature;
              if (!entry.started && entry.name) {
                entry.started = true;
                onEvent({ type: "toolcall_start", id: entry.id, name: entry.name });
              }
            }
          }
        }
      }
    } catch (error) {
      if (signal?.aborted) return this.failed("aborted", "Request aborted");
      return this.failed("error", describeNetworkError(this.name, error));
    }

    const content: Array<TextContent | ThinkingContent | ToolCall> = [];
    if (thinking) content.push({ type: "thinking", thinking });
    if (text) content.push({ type: "text", text });
    const sortedCalls = [...pendingCalls.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, entry] of sortedCalls) {
      if (!entry.name) continue;
      content.push({
        type: "toolCall",
        id: entry.id,
        name: entry.name,
        arguments: parseToolArguments(entry.rawArgs),
        ...(entry.extraContent ? { extraContent: entry.extraContent } : {}),
        ...(entry.thoughtSignature ? { thoughtSignature: entry.thoughtSignature } : {}),
      });
    }

    const hasToolCalls = content.some((b) => b.type === "toolCall");
    return {
      role: "assistant",
      content,
      provider: this.name,
      model: this.model,
      stopReason: mapFinishReason(finishReason, hasToolCalls),
      usage,
      timestamp: Date.now(),
    };
  }

  private fromNonStreaming(
    json: StreamChunk,
    onEvent: (event: AssistantStreamEvent) => void,
  ): AssistantMessage {
    if (json.error?.message) return this.failed("error", json.error.message);
    const usage: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    if (json.usage) applyUsage(usage, json.usage);
    const choice = json.choices?.[0];
    const msg = choice?.message;
    const content: Array<TextContent | ThinkingContent | ToolCall> = [];
    const reasoning = msg?.reasoning_content ?? msg?.reasoning;
    if (reasoning) {
      content.push({ type: "thinking", thinking: reasoning });
      onEvent({ type: "thinking_delta", delta: reasoning });
    }
    if (msg?.content) {
      content.push({ type: "text", text: msg.content });
      onEvent({ type: "text_delta", delta: msg.content });
    }
    for (const [i, tc] of (msg?.tool_calls ?? []).entries()) {
      const name = tc.function?.name;
      if (!name) continue;
      const id = tc.id ?? `call_${i}`;
      onEvent({ type: "toolcall_start", id, name });
      content.push({
        type: "toolCall",
        id,
        name,
        arguments: parseToolArguments(tc.function?.arguments ?? ""),
        ...(tc.extra_content ? { extraContent: tc.extra_content } : {}),
        ...(tc.thought_signature ? { thoughtSignature: tc.thought_signature } : {}),
      });
    }
    const hasToolCalls = content.some((b) => b.type === "toolCall");
    return {
      role: "assistant",
      content,
      provider: this.name,
      model: this.model,
      stopReason: mapFinishReason(choice?.finish_reason ?? null, hasToolCalls),
      usage,
      timestamp: Date.now(),
    };
  }

  private failed(stopReason: "error" | "aborted", errorMessage: string): AssistantMessage {
    return {
      role: "assistant",
      content: [],
      provider: this.name,
      model: this.model,
      stopReason,
      errorMessage,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      timestamp: Date.now(),
    };
  }
}

export function toOpenAIMessages(systemPrompt: string, messages: Message[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = [];
  if (systemPrompt) out.push({ role: "system", content: systemPrompt });

  for (const message of messages) {
    if (message.role === "user") {
      const content =
        typeof message.content === "string"
          ? message.content
          : message.content.map((c) => c.text).join("\n");
      out.push({ role: "user", content });
    } else if (message.role === "assistant") {
      const textParts: string[] = [];
      const toolCalls: NonNullable<OpenAIMessage["tool_calls"]> = [];
      for (const block of message.content) {
        if (block.type === "text") textParts.push(block.text);
        else if (block.type === "toolCall") {
          toolCalls.push({
            id: block.id,
            type: "function",
            function: { name: block.name, arguments: JSON.stringify(block.arguments) },
            ...(block.extraContent ? { extra_content: block.extraContent } : {}),
            ...(block.thoughtSignature ? { thought_signature: block.thoughtSignature } : {}),
          });
        }
      }
      const text = textParts.join("");
      const msg: OpenAIMessage = {
        role: "assistant",
        content: text || (toolCalls.length > 0 ? null : ""),
      };
      if (toolCalls.length > 0) msg.tool_calls = toolCalls;
      out.push(msg);
    } else if (message.role === "toolResult") {
      out.push({
        role: "tool",
        tool_call_id: message.toolCallId,
        content: message.content.map((c) => c.text).join("\n"),
      });
    }
  }
  return out;
}

/**
 * The tools a request lists. Those loaded on demand stay out, even once loaded: the list opens
 * the prompt, so adding to it would undo the provider's cache for the whole conversation.
 */
export function toOpenAITools(tools: readonly AgentTool[]): OpenAITool[] {
  const listed = tools.filter((t) => !t.deferred).map(toOpenAITool);
  return listed.length < tools.length ? [...listed, toOpenAITool(TOOL_RUN_DEFINITION)] : listed;
}

export function toOpenAITool(
  tool: Pick<AgentTool, "name" | "description" | "parameters">,
): OpenAITool {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

function parseToolArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function applyUsage(target: Usage, source: NonNullable<StreamChunk["usage"]>): void {
  const cached = source.prompt_tokens_details;
  if (typeof cached?.cached_tokens === "number") target.cacheReadTokens = cached.cached_tokens;
  if (typeof cached?.cache_write_tokens === "number")
    target.cacheWriteTokens = cached.cache_write_tokens;
  // prompt_tokens counts the cached ones too. Usage keeps them apart, as Anthropic's API does.
  if (typeof source.prompt_tokens === "number")
    target.inputTokens = Math.max(
      0,
      source.prompt_tokens - target.cacheReadTokens - target.cacheWriteTokens,
    );
  if (typeof source.completion_tokens === "number") target.outputTokens = source.completion_tokens;
}

function mapFinishReason(reason: string | null, hasToolCalls: boolean): StopReason {
  if (hasToolCalls) return "toolUse";
  switch (reason) {
    case "tool_calls":
    case "function_call":
      return "toolUse";
    case "length":
      return "length";
    case "content_filter":
      return "refusal";
    default:
      return "stop";
  }
}

function describeHttpError(provider: string, status: number, body: string): string {
  let detail = "";
  try {
    const raw = JSON.parse(body) as unknown;
    const parsed = (Array.isArray(raw) ? raw[0] : raw) as {
      error?: { message?: string };
      message?: string;
    };
    detail = parsed?.error?.message ?? parsed?.message ?? "";
  } catch {
    detail = body.trim().slice(0, 200);
  }
  if (status === 401 || status === 403) {
    return `${provider} rejected the API key (${status}). Run \`diatomic login\` or check your key.${detail ? ` ${detail}` : ""}`;
  }
  if (status === 429) {
    return `${provider} rate limited the request (429).${detail ? ` ${detail}` : ""}`;
  }
  return `${provider} request failed (${status})${detail ? `: ${detail}` : "."}`;
}

function describeNetworkError(provider: string, error: unknown): string {
  return error instanceof Error ? `${provider}: ${error.message}` : `${provider}: ${String(error)}`;
}
