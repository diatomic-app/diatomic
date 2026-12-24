import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaTool,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { loadedTools } from "../tool-search.js";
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

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AnthropicProviderOptions {
  /** Model id. Default: claude-opus-5-5. */
  model?: string;
  /**
   * API key. When left out the SDK finds credentials itself: ANTHROPIC_API_KEY,
   * ANTHROPIC_AUTH_TOKEN, or a profile from `ant auth login`.
   */
  apiKey?: string;
  /** How hard the model works on each step. Default: high. */
  effort?: Effort;
  maxTokens?: number;
  /** Use a client you built yourself, e.g. in tests. */
  client?: Anthropic;
}

/** Models from before Claude 4.5, whose API can't load tools on demand. */
const NO_TOOL_SEARCH = /claude-(?:[23]|instant|(?:opus|sonnet)-4(?:-[01])?(?:-\d{8})?$)/;

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/**
 * Claude through the Anthropic Messages API, streamed.
 *
 * - Adaptive thinking with readable summaries, so the CLI can show what the model is thinking.
 * - Server-side refusal fallbacks ("default"), so a policy decline is retried on the fallback
 *   model the API picks instead of ending the run.
 * - Tool inputs stream as they are generated (`eager_input_streaming`); the agent loop
 *   validates every input against its schema before a tool runs.
 * - Tools loaded on demand are sent with `defer_loading`, which keeps them out of the prompt until
 *   tool_search's result refers to them. The prompt's start stays the same, and so does its cache.
 * - Thinking blocks are kept as-is and sent back unchanged, as the API requires.
 */
export class AnthropicProvider implements ModelProvider {
  readonly name = "anthropic";
  readonly model: string;
  private readonly client: Anthropic;
  private readonly effort: Effort;
  private readonly maxTokens: number;
  /** Whether the API loads tools on demand. If not, every tool is listed from the start. */
  private loadsTools: boolean;

  constructor(options: AnthropicProviderOptions = {}) {
    this.model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
    this.loadsTools = !NO_TOOL_SEARCH.test(this.model);
    this.effort = options.effort ?? "high";
    this.maxTokens = options.maxTokens ?? 64_000;
    this.client =
      options.client ??
      new Anthropic(options.apiKey === undefined ? {} : { apiKey: options.apiKey });
  }

  async stream(
    request: ModelRequest,
    onEvent: (event: AssistantStreamEvent) => void,
  ): Promise<AssistantMessage> {
    const { signal } = request;
    // An unparseable streamed tool input or a dropped connection is not an API error: retry
    // the turn a couple of times before giving up.
    let attempts = 0;
    while (true) {
      try {
        const final = await this.streamOnce(request, onEvent);
        return toAssistantMessage(final, this.name);
      } catch (error) {
        if (signal?.aborted) return this.failed("aborted", "Request aborted");
        // A gateway in front of the API may not know this yet.
        if (
          this.loadsTools &&
          error instanceof Anthropic.BadRequestError &&
          /defer_loading|tool_reference/.test(error.message)
        ) {
          this.loadsTools = false;
          continue;
        }
        if (
          error instanceof Anthropic.APIError ||
          error instanceof Anthropic.CredentialsError ||
          attempts++ >= 2
        ) {
          return this.failed("error", describeError(error));
        }
      }
    }
  }

  private async streamOnce(
    request: ModelRequest,
    onEvent: (event: AssistantStreamEvent) => void,
  ): Promise<BetaMessage> {
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: this.maxTokens,
        // Two cache breakpoints: here, so a new conversation still reads the tools and system
        // prompt from the last one, and the top-level one, which moves along with the transcript.
        ...(request.systemPrompt
          ? {
              system: [
                {
                  type: "text" as const,
                  text: request.systemPrompt,
                  cache_control: { type: "ephemeral" as const },
                },
              ],
            }
          : {}),
        messages: toAnthropicMessages(request.messages, this.loadsTools),
        tools: request.tools.map((tool) => toAnthropicTool(tool, this.loadsTools)),
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: this.effort },
        cache_control: { type: "ephemeral" },
        betas: [FALLBACK_BETA],
        fallbacks: "default",
      },
      request.signal ? { signal: request.signal } : undefined,
    );

    for await (const event of stream) {
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        onEvent({
          type: "toolcall_start",
          id: event.content_block.id,
          name: event.content_block.name,
        });
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "text_delta")
          onEvent({ type: "text_delta", delta: event.delta.text });
        else if (event.delta.type === "thinking_delta") {
          onEvent({ type: "thinking_delta", delta: event.delta.thinking });
        }
      }
    }
    return stream.finalMessage();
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

export function toAssistantMessage(message: BetaMessage, provider: string): AssistantMessage {
  const content: Array<TextContent | ThinkingContent | ToolCall> = [];
  for (const block of message.content) {
    if (block.type === "text") content.push({ type: "text", text: block.text });
    else if (block.type === "thinking")
      content.push({ type: "thinking", thinking: block.thinking });
    else if (block.type === "tool_use") {
      content.push({
        type: "toolCall",
        id: block.id,
        name: block.name,
        arguments: isRecord(block.input) ? block.input : {},
      });
    }
  }
  const usage: Usage = {
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
  };
  return {
    role: "assistant",
    content,
    provider,
    model: message.model,
    stopReason: toStopReason(message.stop_reason),
    usage,
    providerContent: message.content satisfies BetaContentBlock[],
    timestamp: Date.now(),
  };
}

function toStopReason(reason: BetaMessage["stop_reason"]): StopReason {
  switch (reason) {
    case "tool_use":
      return "toolUse";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "length";
    case "refusal":
      return "refusal";
    default:
      return "stop";
  }
}

/**
 * Turn the transcript into Messages API turns. Failed or aborted assistant messages are left
 * out, and consecutive turns of the same role are merged, so all tool results for one
 * assistant message travel in a single user message. With `loadsTools`, tool_search's results are
 * references the API turns into the tools' definitions.
 */
export function toAnthropicMessages(
  messages: readonly Message[],
  loadsTools = false,
): BetaMessageParam[] {
  const out: BetaMessageParam[] = [];
  const push = (role: "user" | "assistant", blocks: BetaContentBlockParam[]) => {
    if (blocks.length === 0) return;
    const last = out.at(-1);
    if (last && last.role === role && Array.isArray(last.content)) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };

  for (const message of messages) {
    switch (message.role) {
      case "user":
        push(
          "user",
          typeof message.content === "string"
            ? [{ type: "text", text: message.content }]
            : message.content.map((c) => ({ type: "text" as const, text: c.text })),
        );
        break;
      case "assistant": {
        if (message.stopReason === "error" || message.stopReason === "aborted") break;
        if (message.provider === "anthropic" && Array.isArray(message.providerContent)) {
          // Send the provider's own blocks back unchanged (thinking blocks must not be edited).
          push("assistant", message.providerContent as BetaContentBlockParam[]);
        } else {
          push(
            "assistant",
            message.content.flatMap((c): BetaContentBlockParam[] => {
              if (c.type === "text") return c.text ? [{ type: "text", text: c.text }] : [];
              if (c.type === "toolCall") {
                return [{ type: "tool_use", id: c.id, name: c.name, input: c.arguments }];
              }
              return [];
            }),
          );
        }
        break;
      }
      case "toolResult": {
        const loaded = loadsTools ? loadedTools(message) : [];
        push("user", [
          {
            type: "tool_result",
            tool_use_id: message.toolCallId,
            content: loaded.length
              ? loaded.map((name) => ({ type: "tool_reference" as const, tool_name: name }))
              : message.content.length > 0
                ? message.content
                : [{ type: "text", text: "(no output)" }],
            is_error: message.isError,
          },
        ]);
        break;
      }
    }
  }
  return out;
}

function toAnthropicTool(tool: AgentTool, loadsTools: boolean): BetaTool {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters as BetaTool.InputSchema,
    ...(tool.deferred && loadsTools ? { defer_loading: true } : { eager_input_streaming: true }),
  };
}

function describeError(error: unknown): string {
  if (error instanceof Anthropic.CredentialsError) {
    return "No Anthropic credentials found. Set ANTHROPIC_API_KEY, or run `ant auth login`.";
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return "Anthropic rejected the credentials. Set ANTHROPIC_API_KEY, or run `ant auth login`.";
  }
  if (error instanceof Anthropic.RateLimitError)
    return `Rate limited by Anthropic: ${error.message}`;
  if (error instanceof Anthropic.APIError)
    return `Anthropic API error ${error.status ?? ""}: ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
