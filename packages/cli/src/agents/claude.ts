import { readFileSync } from "node:fs";
import { DECLINED, designQuestion, inProject, lineDiff, OUTSIDE, type Question } from "./ask.js";
import { type JsonLinesInput, lastLine, runJsonLines } from "./process.js";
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

const EDITS = new Set(["Edit", "Write", "NotebookEdit"]);

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** What to ask the person about a tool call, or a yes or no that needs no question. */
export function claudeQuestion(name: string, input: Json, ctx: SessionContext): Question | boolean {
  const path = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof path === "string" && !ctx.yolo && !inProject(ctx.cwd, path)) return false;
  if (EDITS.has(name)) {
    const file = String(path ?? "");
    const diff =
      name === "Write"
        ? lineDiff(read(file), String(input.content ?? ""))
        : lineDiff(
            String(input.old_string ?? ""),
            String(input.new_string ?? input.new_source ?? ""),
          );
    return { kind: "edit", detail: file, diff };
  }
  if (name === "Bash") return { kind: "command", detail: String(input.command ?? "") };
  if (name.startsWith("mcp__diatomic__"))
    return designQuestion(toolName(name), input, ctx.writeTools);
  return { kind: "tool", detail: [name, path ?? input.url ?? ""].filter(Boolean).join(" ") };
}

/** Answers Claude Code's permission questions, which come as control requests in ask mode. */
export function claudeAnswers(events: TurnEvents, ctx: SessionContext) {
  const open = new Map<string, AbortController>();
  return (event: Json, io: JsonLinesInput): void => {
    const id = String(event.request_id);
    if (event.type === "control_cancel_request") {
      open.get(id)?.abort();
      return;
    }
    const request = (event.request ?? {}) as Json;
    const reply = (response: Json) =>
      io.send({ type: "control_response", response: { request_id: id, ...response } });
    if (request.subtype !== "can_use_tool") {
      reply({ subtype: "error", error: "Not supported" });
      return;
    }
    const input = (request.input ?? {}) as Json;
    const question = claudeQuestion(String(request.tool_name), input, ctx);
    const deny = (message: string) =>
      reply({ subtype: "success", response: { behavior: "deny", message } });
    if (!question) {
      deny(OUTSIDE);
      return;
    }
    const allow = () =>
      reply({ subtype: "success", response: { behavior: "allow", updatedInput: input } });
    if (question === true) {
      allow();
      return;
    }
    const withdrawn = new AbortController();
    open.set(id, withdrawn);
    void events.ask(question, withdrawn.signal).then((yes) => {
      open.delete(id);
      if (withdrawn.signal.aborted) return;
      if (yes) allow();
      else deny(DECLINED);
    });
  };
}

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
      const ask = choice.mode === "ask";
      const answer = claudeAnswers(events, ctx);
      const { code, stderr } = await runJsonLines({
        command,
        args: [
          "-p",
          "--output-format=stream-json",
          "--verbose",
          "--include-partial-messages",
          ...(ask
            ? [
                "--input-format=stream-json",
                "--permission-mode=default",
                "--permission-prompt-tool=stdio",
                // Edits are asked about even where the person's own rules allow them. Commands
                // follow those rules, and Claude Code asks about the rest.
                `--settings=${JSON.stringify({ permissions: { ask: [...EDITS, ...ctx.writeTools.map((t) => `mcp__diatomic__${t}`)] } })}`,
              ]
            : [
                // File edits in the project go ahead. Anything else follows the person's own
                // rules, and is refused where Claude Code would have asked.
                `--permission-mode=${ctx.yolo ? "bypassPermissions" : "acceptEdits"}`,
              ]),
          // Its questions come as text, which the person answers with their next message.
          "--disallowedTools=AskUserQuestion",
          "--allowedTools=mcp__diatomic",
          `--mcp-config=${JSON.stringify({ mcpServers: { diatomic: { command: mcpCommand, args: mcpArgs } } })}`,
          ...(choice.model ? [`--model=${choice.model}`] : []),
          ...(choice.effort ? [`--effort=${choice.effort}`] : []),
          ...(session ? [`--resume=${session}`] : []),
        ],
        cwd: ctx.cwd,
        input: ask
          ? JSON.stringify({ type: "user", message: { role: "user", content: prompt } })
          : prompt,
        interactive: ask,
        signal,
        onEvent(event, io) {
          if (String(event.type).startsWith("control_")) answer(event, io);
          else handle(event);
          if (ask && event.type === "result") io.end();
        },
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
