import type { AgentEvent, AssistantMessage, ToolResult } from "@diatomic-app/agent";

const useColor = !process.env.NO_COLOR && process.stdout.isTTY;
const paint = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const dim = paint("2");
export const bold = paint("1");
export const red = paint("31");
export const green = paint("32");
export const cyan = paint("36");

export interface Output {
  write(text: string): void;
}

/** Prints agent events as a terminal transcript. */
export class Renderer {
  private mode: "none" | "text" | "thinking" = "none";

  constructor(private readonly out: Output = process.stdout) {}

  handle = (event: AgentEvent): void => {
    switch (event.type) {
      case "message_update":
        if (event.event.type === "text_delta") this.stream("text", event.event.delta);
        else if (event.event.type === "thinking_delta") this.stream("thinking", event.event.delta);
        break;
      case "message_end":
        if (event.message.role === "assistant") this.endAssistant(event.message);
        break;
      case "tool_execution_start":
        this.break();
        this.out.write(`${cyan("●")} ${bold(event.toolName)} ${dim(summarizeArgs(event.args))}\n`);
        break;
      case "tool_execution_end":
        this.out.write(`${formatResult(event.result, event.isError)}\n`);
        break;
      default:
        break;
    }
  };

  private stream(mode: "text" | "thinking", delta: string): void {
    if (this.mode !== mode) {
      this.break();
      if (mode === "thinking") this.out.write(dim("thinking: "));
      this.mode = mode;
    }
    this.out.write(mode === "thinking" ? dim(delta) : delta);
  }

  private break(): void {
    if (this.mode !== "none") this.out.write("\n");
    this.mode = "none";
  }

  private endAssistant(message: AssistantMessage): void {
    this.break();
    if (message.stopReason === "error")
      this.out.write(`${red(`Error: ${message.errorMessage}`)}\n`);
    else if (message.stopReason === "aborted") this.out.write(`${dim("(stopped)")}\n`);
    else if (message.stopReason === "refusal")
      this.out.write(`${red("The model declined this request.")}\n`);
    else if (message.stopReason === "length")
      this.out.write(`${dim("(hit the output token limit)")}\n`);
  }
}

export function summarizeArgs(args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const a = args as Record<string, unknown>;
  const main = a.command ?? a.path ?? JSON.stringify(a);
  return truncate(String(main).replace(/\s+/g, " "), 100);
}

function formatResult(result: ToolResult, isError: boolean): string {
  const body = result.content
    .map((c) => c.text)
    .join("\n")
    .trimEnd();
  const lines = body.split("\n");
  const shown = lines.slice(0, 6).map((l) => `  ${truncate(l, 160)}`);
  if (lines.length > 6) shown.push(`  … ${lines.length - 6} more lines`);
  const text = shown.join("\n");
  return isError ? red(text) : dim(text);
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function usageLine(
  messages: readonly { role: string; usage?: AssistantMessage["usage"] }[],
): string {
  let input = 0;
  let output = 0;
  let cached = 0;
  for (const m of messages) {
    if (m.role !== "assistant" || !m.usage) continue;
    input += m.usage.inputTokens + m.usage.cacheWriteTokens;
    cached += m.usage.cacheReadTokens;
    output += m.usage.outputTokens;
  }
  return `tokens: ${input} in, ${cached} cached, ${output} out`;
}
