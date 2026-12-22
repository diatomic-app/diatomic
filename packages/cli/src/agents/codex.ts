import { createInterface } from "node:readline";
import { lastLine, parseLine, runJsonLines, start, stop } from "./process.js";
import {
  type AgentOptions,
  type AgentSession,
  efforts,
  type ModelOption,
  type SessionContext,
  type TurnEvents,
} from "./types.js";

type Json = Record<string, unknown>;

/** Turns `codex exec --json` output into turn events. */
export function codexEvents(events: TurnEvents) {
  const state: { thread?: string; error?: string; finished: boolean } = { finished: false };
  const handle = (event: Json): void => {
    if (event.type === "thread.started") state.thread = String(event.thread_id);
    else if (event.type === "turn.completed") {
      state.finished = true;
      // Codex reports a dropped connection as an error, then retries.
      delete state.error;
    } else if (event.type === "turn.failed")
      state.error = String((event.error as Json | undefined)?.message ?? "Codex stopped.");
    else if (event.type === "error") state.error = String(event.message ?? "Codex stopped.");
    else if (/^item\.(started|updated|completed)$/.test(String(event.type))) {
      const item = (event.item ?? {}) as Json;
      const ended = event.type === "item.completed";
      const status = !ended ? "running" : item.status === "failed" ? "error" : "done";
      const id = String(item.id);
      if (item.type === "agent_message" && ended) {
        events.text(String(item.text ?? ""));
        events.endText();
      } else if (item.type === "command_execution") {
        events.tool({ id, name: "shell", detail: String(item.command ?? ""), status });
      } else if (item.type === "mcp_tool_call") {
        events.tool({ id, name: String(item.tool ?? "tool"), status });
      } else if (item.type === "file_change") {
        for (const [i, change] of ((item.changes ?? []) as Json[]).entries()) {
          const path = String(change.path ?? "");
          events.tool({ id: `${id}-${i}`, name: "edit", detail: path, path, status });
        }
      }
    }
  };
  return { state, handle };
}

/** The models this Codex offers, from its own app server. Empty when it can't say. */
async function codexModels(command: string, cwd: string): Promise<ModelOption[]> {
  const { child } = start(command, ["app-server"], cwd);
  const timer = setTimeout(() => stop(child), 8000);
  child.on("error", () => {});
  try {
    const send = (message: Json) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "diatomic", version: "1" } },
    });
    send({ method: "initialized" });
    send({ id: 2, method: "model/list", params: {} });
    for await (const line of createInterface({ input: child.stdout })) {
      const message = parseLine(line);
      if (message?.id !== 2) continue;
      const list = ((message.result as Json | undefined)?.data ?? []) as Json[];
      return list
        .filter((m) => !m.hidden)
        .map((m) => ({
          id: String(m.model ?? m.id),
          name: String(m.displayName ?? m.id),
          efforts: efforts(
            ((m.supportedReasoningEfforts ?? []) as Json[]).map((e) => String(e.reasoningEffort)),
          ),
        }));
    }
    return [];
  } finally {
    clearTimeout(timer);
    stop(child);
  }
}

/**
 * Codex, run as the person installed it and signed in to it. Each turn is one `codex exec`,
 * resuming the same thread, inside Codex's own sandbox: it can write in the project only.
 */
export function codexSession(command: string, ctx: SessionContext): AgentSession {
  let thread: string | undefined;
  let options: Promise<AgentOptions> | undefined;
  return {
    options() {
      options ??= codexModels(command, ctx.cwd)
        .catch(() => [])
        .then((models) => ({
          models,
          efforts: efforts(["low", "medium", "high", "xhigh"]),
          customModel: true,
        }));
      return options;
    },
    async run(prompt, choice, events, signal) {
      const [mcpCommand, ...mcpArgs] = ctx.mcp;
      const set = (key: string, value: unknown) => ["-c", `${key}=${JSON.stringify(value)}`];
      const { state, handle } = codexEvents(events);
      const { code, stderr } = await runJsonLines({
        command,
        args: [
          "exec",
          "--json",
          "--skip-git-repo-check",
          ...(ctx.yolo
            ? ["--dangerously-bypass-approvals-and-sandbox"]
            : ["--sandbox=workspace-write", ...set("approval_policy", "never")]),
          ...set("mcp_servers.diatomic.command", mcpCommand),
          ...set("mcp_servers.diatomic.args", mcpArgs),
          ...set("mcp_servers.diatomic.default_tools_approval_mode", "approve"),
          ...(choice.model ? [`--model=${choice.model}`] : []),
          ...(choice.effort ? set("model_reasoning_effort", choice.effort) : []),
          ...(thread ? ["resume", thread] : []),
          "-",
        ],
        cwd: ctx.cwd,
        input: prompt,
        signal,
        onEvent: handle,
      });
      if (state.thread) thread = state.thread;
      if (signal.aborted) return;
      if (state.error) throw new Error(state.error);
      if (!state.finished) throw new Error(lastLine(stderr) || `Codex quit (exit code ${code}).`);
    },
    close() {},
  };
}
