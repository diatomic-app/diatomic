/**
 * Core types for the Diatomic agent.
 *
 * The message and event shapes follow pi's agent core (badlogic/pi-mono, MIT), cut down to
 * what Diatomic needs. See NOTICE for the copyright notice.
 */

// ---------------------------------------------------------------------------
// Content and messages
// ---------------------------------------------------------------------------

export interface TextContent {
  type: "text";
  text: string;
}

export interface ThinkingContent {
  type: "thinking";
  /** Readable reasoning summary. Empty when the provider omits it. */
  thinking: string;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Provider-specific tool call metadata (e.g. Gemini's `extra_content.google.thought_signature`), replayed unchanged. */
  extraContent?: Record<string, unknown>;
  thoughtSignature?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * Why the model stopped.
 * - `stop`: it finished its answer.
 * - `toolUse`: it wants tool results before it goes on.
 * - `length`: it hit the output token limit.
 * - `refusal`: it declined the request.
 * - `error` / `aborted`: the request failed or was cancelled.
 */
export type StopReason = "stop" | "toolUse" | "length" | "refusal" | "error" | "aborted";

export interface UserMessage {
  role: "user";
  content: string | TextContent[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: Array<TextContent | ThinkingContent | ToolCall>;
  /** Provider that produced the message, e.g. "anthropic". */
  provider: string;
  model: string;
  stopReason: StopReason;
  usage: Usage;
  errorMessage?: string;
  /**
   * The provider's own content blocks, kept so they can be sent back unchanged on the next
   * request (Anthropic requires thinking blocks to be replayed byte for byte).
   */
  providerContent?: unknown;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: TextContent[];
  isError: boolean;
  details?: unknown;
  durationMs?: number;
  timestamp: number;
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** The subset of JSON Schema that Diatomic tools use and validate. */
export interface JsonSchema {
  type?: "object" | "string" | "number" | "integer" | "boolean" | "array";
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: readonly (string | number)[];
  additionalProperties?: boolean | JsonSchema;
}

export interface ToolResult<TDetails = unknown> {
  content: TextContent[];
  details?: TDetails;
  /** Data for the tool's view (uiResource) that the model doesn't need. */
  viewData?: Record<string, unknown>;
  /** Set by a tool that failed in a way the model should see as an error. */
  isError?: boolean;
}

/**
 * Hints about what a tool does, in MCP's terms. Claude's connector directory and OpenAI's app
 * directory both require them on every tool.
 */
export interface ToolAnnotations {
  /** Only reads or computes; changes nothing. */
  readOnlyHint: boolean;
  /** Can delete or overwrite something, or do something that can't be undone. */
  destructiveHint: boolean;
  /** Reaches outside a closed set of data, e.g. the network or arbitrary commands. */
  openWorldHint: boolean;
  /** Calling it twice with the same arguments has no further effect. */
  idempotentHint?: boolean;
}

export interface AgentTool<TArgs = Record<string, unknown>, TDetails = unknown> {
  name: string;
  /** Short label for UIs, e.g. "Read file". */
  label: string;
  description: string;
  parameters: JsonSchema;
  annotations: ToolAnnotations;
  /** URI of the MCP App view that shows this tool's result, in clients that support one. */
  uiResource?: string;
  /** Loaded on demand: the model knows its name, and asks tool_search for the rest. */
  deferred?: boolean;
  /** Run this tool alone, never in parallel with other calls from the same message. */
  executionMode?: "parallel" | "sequential";
  execute(
    toolCallId: string,
    args: TArgs,
    signal: AbortSignal | undefined,
    onUpdate?: (partial: ToolResult<TDetails>) => void,
  ): Promise<ToolResult<TDetails>>;
}

// ---------------------------------------------------------------------------
// Model providers
// ---------------------------------------------------------------------------

export interface ModelRequest {
  systemPrompt: string;
  messages: Message[];
  tools: AgentTool[];
  signal?: AbortSignal;
}

/** Streaming events a provider emits while it builds one assistant message. */
export type AssistantStreamEvent =
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "toolcall_start"; id: string; name: string };

/**
 * A model provider. `stream` must never throw: failures come back as an assistant message
 * whose `stopReason` is `error` or `aborted`.
 */
export interface ModelProvider {
  readonly name: string;
  readonly model: string;
  stream(
    request: ModelRequest,
    onEvent: (event: AssistantStreamEvent) => void,
  ): Promise<AssistantMessage>;
}

// ---------------------------------------------------------------------------
// Loop configuration and events
// ---------------------------------------------------------------------------

export interface BeforeToolCallContext {
  toolCall: ToolCall;
  args: Record<string, unknown>;
  tool: AgentTool;
}

export interface BeforeToolCallResult {
  /** Refuse to run the call. The model gets `reason` as an error result. */
  block?: boolean;
  reason?: string;
}

export interface AfterToolCallContext {
  toolCall: ToolCall;
  result: ToolResult;
  isError: boolean;
}

export interface AgentLoopConfig {
  provider: ModelProvider;
  systemPrompt: string;
  tools: AgentTool[];
  /** Run tool calls from one message one at a time ("sequential") or together ("parallel"). */
  toolExecution?: "parallel" | "sequential";
  /** Stop after this many model calls in one run, as a guard against runaway loops. */
  maxTurns?: number;
  /** Ask before a tool runs, e.g. for user approval. */
  beforeToolCall?: (
    ctx: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined> | BeforeToolCallResult | undefined;
  /** Inspect or rewrite a result after a tool ran. */
  afterToolCall?: (
    ctx: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<Partial<ToolResult> | undefined> | Partial<ToolResult> | undefined;
  /** Messages the user typed while the agent was working; sent before the next model call. */
  getSteeringMessages?: () => Promise<Message[]> | Message[];
  /** Messages to handle once the agent would otherwise stop. */
  getFollowUpMessages?: () => Promise<Message[]> | Message[];
}

export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: Message[] }
  | { type: "turn_start" }
  | { type: "turn_end"; message: AssistantMessage; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: Message }
  | { type: "message_update"; message: AssistantMessage; event: AssistantStreamEvent }
  | { type: "message_end"; message: Message }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | {
      type: "tool_execution_update";
      toolCallId: string;
      toolName: string;
      partialResult: ToolResult;
    }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      toolName: string;
      result: ToolResult;
      isError: boolean;
      durationMs?: number;
    };

export type AgentEventSink = (event: AgentEvent) => Promise<void> | void;
