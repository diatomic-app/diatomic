/**
 * Keeps a run from spending tokens on going in circles: refuses a call that keeps failing the
 * same way, stops a run where nothing works any more, and doesn't send a result twice.
 */

import { TOOL_SEARCH, unwrapToolRun } from "./tool-search.js";
import type { AgentTool, Message, ToolCall, ToolResult, ToolResultMessage } from "./types.js";

/** The same call may fail this often before it's refused, until something else changes. */
export const MAX_SAME_FAILURES = 2;
/** A run stops after this many model calls in a row whose tool calls all failed. */
export const MAX_FAILED_TURNS = 8;
/** Shorter results aren't worth replacing. */
const MIN_REPEAT = 400;
const UNCHANGED = "Unchanged: the same as this call's earlier result, above.";

const keyOf = (call: ToolCall) => `${call.name} ${JSON.stringify(call.arguments)}`;
const textOf = (content: { text: string }[]) => content.map((c) => c.text).join("\n");

export class LoopGuard {
  private failures = new Map<string, number>();
  private failedTurns = 0;

  /** The user said something, so what failed before may work now. */
  reset(): void {
    this.failures.clear();
    this.failedTurns = 0;
  }

  /** Why not to run a call, if it only failed so far. */
  refuse(call: ToolCall): string | undefined {
    const failed = this.failures.get(keyOf(call)) ?? 0;
    return failed >= MAX_SAME_FAILURES
      ? `Not run: this exact ${call.name} call already failed ${failed} times and nothing has changed since. Try something else, or tell the user what's in the way.`
      : undefined;
  }

  record(call: ToolCall, tool: AgentTool | undefined, isError: boolean): void {
    if (isError) this.failures.set(keyOf(call), (this.failures.get(keyOf(call)) ?? 0) + 1);
    // After a change, a command or check that failed may pass.
    else if (!tool?.annotations.readOnlyHint) this.failures.clear();
  }

  /** Count a turn's results. True when the run should stop. */
  turnFailed(results: readonly ToolResultMessage[]): boolean {
    this.failedTurns = results.length && results.every((r) => r.isError) ? this.failedTurns + 1 : 0;
    return this.failedTurns >= MAX_FAILED_TURNS;
  }
}

/**
 * A long result the model already has, word for word, from the same call: say so instead of
 * sending it again. The transcript is always sent whole, so the first one is still there.
 */
export function withoutRepeat(
  call: ToolCall,
  result: ToolResult,
  transcript: readonly Message[],
): ToolResult {
  // Claude's API needs tool_search's result as it is.
  if (call.name === TOOL_SEARCH) return result;
  const body = textOf(result.content);
  if (body.length < MIN_REPEAT) return result;
  const key = keyOf(call);
  const same = new Set<string>();
  // The newest one counts: a file may have changed and changed back.
  let latest: string | undefined;
  for (const message of transcript) {
    if (message.role === "assistant") {
      for (const c of message.content)
        if (c.type === "toolCall" && keyOf(unwrapToolRun(c)) === key) same.add(c.id);
    } else if (message.role === "toolResult" && same.has(message.toolCallId)) {
      const earlier = textOf(message.content);
      if (earlier !== UNCHANGED) latest = earlier;
    }
  }
  return latest === body ? { ...result, content: [{ type: "text", text: UNCHANGED }] } : result;
}
