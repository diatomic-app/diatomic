import { lastLine, runJsonLines } from "./process.js";
import { type AgentSession, efforts, type SessionContext, type TurnEvents } from "./types.js";

type Json = Record<string, unknown>;

/** Turns Claude Code's stream-json output into turn events. */
export function claudeEvents(events: TurnEvents) {
  const state: { session?: string; error?: string; finished: boolean } = { finished: false };
  // Text arrives in pieces, then again as a whole message; only one of the two is passed on.
  let streamed = false;
  const names = new Map<string, { name: string; detail?: string; path?: string }>();
  const handle = (event: Json): void => {
    if (typeof event.session_id === "string") state.session = event.session_id;
    if (event.type === "result") {
      state.finished = true;
      if (event.is_error) {
        const errors = Array.isArray(event.errors) ? event.errors.join(" ") : "";
        state.error = String(event.result || errors || "Claude Code stopped with an error.");
      }
      return;
    }
    // A subagent's own messages: its result reaches the main conversation.
    if (event.parent_tool_use_id) return;
    if (event.type === "stream_event") {
      const inner = event.event as Json;
      const delta = inner.delta as Json | undefined;
      if (inner.type === "content_block_delta" && delta?.type === "text_delta") {
        streamed = true;
        events.text(String(delta.text ?? ""));
      } else if (inner.type === "content_block_stop") events.endText();
      return;
    }
    const content = (event.message as Json | undefined)?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as Json[]) {
      if (event.type === "assistant" && block.type === "text") {
        // An error comes as a message too, and again in the result, which reports it.
        if (!streamed && !event.error) {
          events.text(String(block.text ?? ""));
          events.endText();
        }
        streamed = false;
      } else if (event.type === "assistant" && block.type === "tool_use") {
        const input = (block.input ?? {}) as Json;
        const path = input.file_path ?? input.notebook_path;
        const detail = path ?? input.command ?? input.pattern ?? input.url ?? input.description;
        const call = {
          name: toolName(String(block.name)),
          ...(typeof detail === "string" ? { detail } : {}),
          ...(typeof path === "string" && /edit|write/i.test(String(block.name)) ? { path } : {}),
        };
        names.set(String(block.id), call);
        events.tool({ id: String(block.id), ...call, status: "running" });
      } else if (event.type === "user" && block.type === "tool_result") {
        const call = names.get(String(block.tool_use_id));
        if (call)
          events.tool({
            id: String(block.tool_use_id),
            ...call,
            status: block.is_error ? "error" : "done",
          });
      }
    }
  };
  return { state, handle };
}

/** mcp__diatomic__component_check → component_check. */
const toolName = (name: string) => name.replace(/^mcp__diatomic__/, "");

/**
 * Claude Code, run as the person installed it and signed in to it. Diatomic never sees its
 * credentials. Each turn is one `claude -p`, resuming the same session.
 */
export function claudeSession(command: string, ctx: SessionContext): AgentSession {
  let session: string | undefined;
  return {
    async options() {
      return {
        models: [
          { id: "opus", name: "Opus" },
          { id: "sonnet", name: "Sonnet" },
          { id: "haiku", name: "Haiku" },
          { id: "fable", name: "Fable" },
        ],
        efforts: efforts(["low", "medium", "high", "xhigh", "max"]),
        customModel: true,
      };
    },
    async run(prompt, choice, events, signal) {
      const [mcpCommand, ...mcpArgs] = ctx.mcp;
      const { state, handle } = claudeEvents(events);
      const { code, stderr } = await runJsonLines({
        command,
        args: [
          "-p",
          "--output-format=stream-json",
          "--verbose",
          "--include-partial-messages",
          // File edits in the project go ahead. Anything else follows the person's own rules, and
          // is refused where Claude Code would have asked, because there's nobody to ask here.
          `--permission-mode=${ctx.yolo ? "bypassPermissions" : "acceptEdits"}`,
          "--allowedTools=mcp__diatomic",
          `--mcp-config=${JSON.stringify({ mcpServers: { diatomic: { command: mcpCommand, args: mcpArgs } } })}`,
          ...(choice.model ? [`--model=${choice.model}`] : []),
          ...(choice.effort ? [`--effort=${choice.effort}`] : []),
          ...(session ? [`--resume=${session}`] : []),
        ],
        cwd: ctx.cwd,
        input: prompt,
        signal,
        onEvent: handle,
      });
      if (state.session) session = state.session;
      if (signal.aborted) return;
      if (state.error) throw new Error(state.error);
      if (!state.finished)
        throw new Error(lastLine(stderr) || `Claude Code quit (exit code ${code}).`);
    },
    close() {},
  };
}
