import { createInterface } from "node:readline";
import { clip, designQuestion, inProject, type Question } from "./ask.js";
import { lastLine, parseLine, runJsonLines, start, stop } from "./process.js";
import { Connection } from "./rpc.js";
import {
  type AgentOptions,
  type AgentSession,
  efforts,
  type ModelOption,
  type SessionContext,
  type TurnChoice,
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

const START_TIMEOUT_MS = 60_000;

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

/** The command on its own, without the shell Codex runs it in. */
const bare = (command: string) =>
  /^\S*sh -l?c (['"])([\s\S]*)\1$/.exec(command)?.[2]?.replaceAll(`'"'"'`, "'") ?? command;

/** One file's change as lines starting with "+", "-" or a space. */
function changeDiff(change: Json): string {
  const kind = String((change.kind as Json | undefined)?.type ?? change.kind);
  const lines = String(change.diff ?? "")
    .replace(/\n$/, "")
    .split("\n");
  if (kind === "add") return clip(lines.map((l) => `+${l}`));
  if (kind === "delete") return clip(lines.map((l) => `-${l}`));
  return clip(lines.filter((l) => !/^(?:@@|--- |\+\+\+ |\\ )/.test(l)));
}

/** What to ask the person about an approval Codex wants, or a yes or no that needs no question. */
export function codexQuestion(
  method: string,
  params: Json,
  item: Json | undefined,
  ctx: SessionContext,
): Question | boolean {
  if (method === "item/commandExecution/requestApproval")
    return { kind: "command", detail: bare(String(params.command ?? item?.command ?? "")) };
  if (method === "item/fileChange/requestApproval") {
    const changes = (item?.changes ?? []) as Json[];
    const moved = changes.flatMap((c) => (c.kind as Json | undefined)?.move_path ?? []);
    const paths = [...changes.map((c) => c.path), ...moved].map(String);
    // A change that doesn't say what it touches can't be judged by anyone.
    if (!paths.length || (!ctx.yolo && !paths.every((p) => inProject(ctx.cwd, p)))) return false;
    return { kind: "edit", detail: paths.join(", "), diff: changes.map(changeDiff).join("\n") };
  }
  const meta = (params._meta ?? {}) as Json;
  if (meta.codex_approval_kind !== "mcp_tool_call") return false;
  const tool = String(meta.tool_name ?? "");
  return params.serverName === "diatomic"
    ? designQuestion(tool, meta.tool_params as Json | undefined, ctx.writeTools)
    : { kind: "tool", detail: `${String(params.serverName)} ${tool}` };
}

/** `codex exec` can't ask anything, so in ask mode a turn goes through Codex's app server. */
async function askTurn(
  command: string,
  ctx: SessionContext,
  thread: string | undefined,
  prompt: string,
  choice: TurnChoice,
  events: TurnEvents,
  signal: AbortSignal,
): Promise<string | undefined> {
  const [mcpCommand, ...mcpArgs] = ctx.mcp;
  const items = new Map<string, Json>();
  const { state, handle } = codexEvents(events);
  let ended = () => {};
  const turnEnded = new Promise<void>((done) => {
    ended = done;
  });
  const connection = new Connection(
    command,
    ["app-server"],
    ctx.cwd,
    "Codex",
    {},
    async (method, params) => {
      const elicits = method === "mcpServer/elicitation/request";
      if (!elicits && !/^item\/(?:commandExecution|fileChange)\/requestApproval$/.test(method))
        return undefined;
      const question = codexQuestion(method, params, items.get(String(params.itemId)), ctx);
      const yes = typeof question === "boolean" ? question : await events.ask(question);
      if (elicits)
        return { action: yes ? "accept" : "decline", content: yes ? {} : null, _meta: null };
      return { decision: yes ? "accept" : "decline" };
    },
    (method, params) => {
      if (method === "item/started" || method === "item/completed") {
        const item = params.item as Json;
        items.set(String(item.id), item);
        handle({ type: method.replace("/", "."), item: execItem(item) });
      } else if (method === "error") {
        // With willRetry, Codex tries again by itself.
        if (!params.willRetry)
          state.error = String((params.error as Json | undefined)?.message ?? "Codex stopped.");
      } else if (method === "turn/completed") {
        const turn = params.turn as Json;
        const message = (turn.error as Json | undefined)?.message;
        handle(
          turn.status === "failed"
            ? { type: "turn.failed", error: { message: message ?? state.error } }
            : { type: "turn.completed" },
        );
        ended();
      }
    },
  );
  const stopped = () => stop(connection.child);
  signal.addEventListener("abort", stopped, { once: true });
  try {
    await connection.request(
      "initialize",
      { clientInfo: { name: "diatomic", version: "1" } },
      START_TIMEOUT_MS,
    );
    connection.notify("initialized", {});
    const setup = {
      cwd: ctx.cwd,
      // Everything but commands known to only read needs a yes. The sandbox still applies after it.
      approvalPolicy: "untrusted",
      approvalsReviewer: "user",
      sandbox: ctx.yolo ? "danger-full-access" : "workspace-write",
      ...(choice.model ? { model: choice.model } : {}),
      config: {
        "mcp_servers.diatomic.command": mcpCommand,
        "mcp_servers.diatomic.args": mcpArgs,
        "mcp_servers.diatomic.default_tools_approval_mode": "approve",
        ...Object.fromEntries(
          ctx.writeTools.map((t) => [`mcp_servers.diatomic.tools.${t}.approval_mode`, "prompt"]),
        ),
      },
    };
    const started = await connection.request(
      thread ? "thread/resume" : "thread/start",
      { ...setup, ...(thread ? { threadId: thread } : {}) },
      START_TIMEOUT_MS,
    );
    const id = String((started.thread as Json).id);
    state.thread = id;
    await connection.request("turn/start", {
      threadId: id,
      input: [{ type: "text", text: prompt, text_elements: [] }],
      ...(choice.effort ? { effort: choice.effort } : {}),
    });
    await Promise.race([turnEnded, connection.whenEnded]);
    if (state.error && !signal.aborted) throw new Error(state.error);
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener("abort", stopped);
    stop(connection.child);
  }
  return state.thread;
}

/** An app server item in the shape `codex exec --json` gives it. */
function execItem(item: Json): Json {
  const type = String(item.type).replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  // Exec calls a declined change failed.
  return { ...item, type, status: item.status === "declined" ? "failed" : item.status };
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
      if (choice.mode === "ask") {
        thread = (await askTurn(command, ctx, thread, prompt, choice, events, signal)) ?? thread;
        return;
      }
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
