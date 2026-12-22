import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { lastLine, parseLine, start, stop } from "./process.js";
import {
  type AgentOptions,
  type AgentSession,
  type Choice,
  efforts,
  type Option,
  type SessionContext,
  type ToolCall,
  type TurnEvents,
} from "./types.js";

type Json = Record<string, unknown>;

/** The Agent Client Protocol version this client speaks. */
const PROTOCOL_VERSION = 1;
/** Starting an agent includes starting its MCP servers, which can download on the first run. */
const START_TIMEOUT_MS = 60_000;

/** JSON-RPC over an agent's stdin and stdout, one message per line. */
class Connection {
  private nextId = 1;
  private waiting = new Map<
    number,
    { done: (value: Json) => void; fail: (error: Error) => void }
  >();
  private closed: Error | undefined;
  readonly child: ChildProcessWithoutNullStreams;

  constructor(
    command: string,
    args: string[],
    cwd: string,
    private label: string,
    private onRequest: (method: string, params: Json) => unknown,
    private onNotification: (method: string, params: Json) => void,
  ) {
    const { child, stderr } = start(command, args, cwd);
    this.child = child;
    child.once("error", (error) => this.end(error));
    child.once("close", (code) =>
      this.end(new Error(lastLine(stderr()) || `${label} quit (exit code ${code}).`)),
    );
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = parseLine(line);
      if (message) this.receive(message);
    });
  }

  get ended(): boolean {
    return this.closed !== undefined;
  }

  request(method: string, params: Json, timeout?: number): Promise<Json> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise<Json>((done, fail) => {
      const timer = timeout
        ? setTimeout(() => {
            this.waiting.delete(id);
            fail(new Error(`${this.label} didn't answer.`));
          }, timeout)
        : undefined;
      this.waiting.set(id, {
        done: (value) => {
          clearTimeout(timer);
          done(value);
        },
        fail: (error) => {
          clearTimeout(timer);
          fail(error);
        },
      });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params: Json): void {
    this.send({ method, params });
  }

  private send(message: Json): void {
    if (!this.closed) this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  private receive(message: Json): void {
    const params = (message.params ?? {}) as Json;
    if (typeof message.method === "string") {
      if (message.id === undefined) {
        this.onNotification(message.method, params);
        return;
      }
      const result = this.onRequest(message.method, params);
      this.send(
        result === undefined
          ? { id: message.id, error: { code: -32601, message: "Method not found" } }
          : { id: message.id, result },
      );
      return;
    }
    const pending = this.waiting.get(message.id as number);
    if (!pending) return;
    this.waiting.delete(message.id as number);
    const error = message.error as { message?: string; data?: unknown } | undefined;
    if (error) pending.fail(new Error(error.message || `${this.label} reported an error.`));
    else pending.done((message.result ?? {}) as Json);
  }

  private end(error: Error): void {
    if (this.closed) return;
    this.closed = error;
    for (const { fail } of this.waiting.values()) fail(error);
    this.waiting.clear();
  }
}

/** The files a tool call works on. */
function pathsOf(call: Json): string[] {
  const from = (list: unknown) =>
    (Array.isArray(list) ? (list as Json[]) : []).flatMap((x) =>
      typeof x.path === "string" ? [x.path] : [],
    );
  return [...new Set([...from(call.locations), ...from(call.content)])];
}

/** Kinds of call that only look, so they never need a yes. */
const READS = new Set(["read", "search", "think"]);

/**
 * Whether to allow a call the agent asks about. Reading, and changing files in the project, go
 * ahead. Commands, deletes and anything outside the project don't, since nobody is there to ask.
 */
export function allows(call: Json, cwd: string, yolo: boolean): boolean {
  if (yolo) return true;
  const kind = String(call.kind ?? "other");
  const title = String(call.title ?? "");
  // An MCP tool's name starts with its server's. A command's title is the command, so it doesn't
  // count there.
  if (kind === "other" && /^(?:mcp__)?diatomic(?:__|_|[-/.: ])/.test(title)) return true;
  const paths = pathsOf(call);
  const inside = paths.every((p) => {
    const rel = relative(cwd, resolve(cwd, p));
    return !rel.startsWith("..") && !isAbsolute(rel);
  });
  if (READS.has(kind)) return inside;
  return kind === "edit" && paths.length > 0 && inside;
}

function permission(params: Json, call: Json, ctx: SessionContext): Json {
  const options = (params.options ?? []) as Json[];
  const pick = (kinds: string[]) =>
    kinds.map((k) => options.find((o) => o.kind === k)).find((o) => o !== undefined);
  // Only ever for this one call, so a yes never outlives it in the agent's own settings.
  const option = allows(call, ctx.cwd, ctx.yolo)
    ? pick(["allow_once"])
    : pick(["reject_once", "reject_always"]);
  return option
    ? { outcome: { outcome: "selected", optionId: option.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

interface Select extends Option {
  category?: string;
  current: string;
  choices: Option[];
}

/** Config options with a list of values, with grouped values flattened. */
function selects(list: unknown): Select[] {
  return ((Array.isArray(list) ? list : []) as Json[])
    .filter((o) => o.type === "select")
    .map((o) => ({
      id: String(o.id),
      name: String(o.name),
      ...(o.category ? { category: String(o.category) } : {}),
      current: String(o.currentValue ?? ""),
      choices: ((o.options ?? []) as Json[])
        .flatMap((v) => (Array.isArray(v.options) ? (v.options as Json[]) : [v]))
        .map((v) => ({ id: String(v.value), name: String(v.name ?? v.value) })),
    }));
}

/** An agent that speaks the Agent Client Protocol: one process, one session, many turns. */
export function acpSession(
  command: string,
  args: string[],
  label: string,
  ctx: SessionContext,
): AgentSession {
  let connection: Connection | undefined;
  let opening: Promise<{ connection: Connection; id: string }> | undefined;
  let config: Select[] = [];
  /** Agents from before config options list their models separately. */
  let oldModels: { current: string; choices: Option[] } | undefined;
  /** What the agent uses unless told otherwise, to go back to. */
  const defaults = new Map<string, string>();
  let events: TurnEvents | undefined;
  const calls = new Map<string, Json>();

  const setConfig = (list: unknown) => {
    if (!Array.isArray(list)) return;
    config = selects(list);
    for (const o of config) if (!defaults.has(o.id)) defaults.set(o.id, o.current);
  };
  const mergeCall = (update: Json): Json => {
    const id = String(update.toolCallId);
    const call = { ...calls.get(id) };
    for (const [k, v] of Object.entries(update)) if (v !== null && v !== undefined) call[k] = v;
    calls.set(id, call);
    return call;
  };

  const onUpdate = (update: Json) => {
    const kind = update.sessionUpdate;
    if (kind === "config_option_update") setConfig(update.configOptions);
    if (!events) return;
    if (kind === "agent_message_chunk") {
      const content = update.content as Json | undefined;
      if (content?.type === "text") events.text(String(content.text ?? ""));
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      events.endText();
      const call = mergeCall(update);
      const path = pathsOf(call)[0];
      const status: ToolCall["status"] =
        call.status === "completed" ? "done" : call.status === "failed" ? "error" : "running";
      events.tool({
        id: String(call.toolCallId),
        name: String(call.kind && call.kind !== "other" ? call.kind : (call.title ?? "tool")),
        ...(path || call.title ? { detail: path ?? String(call.title) } : {}),
        ...(path && call.kind === "edit" ? { path } : {}),
        status,
      });
    }
  };

  const open = () => {
    if (connection?.ended) opening = undefined;
    opening ??= (async () => {
      defaults.clear();
      const c = new Connection(
        command,
        args,
        ctx.cwd,
        label,
        (method, params) =>
          method === "session/request_permission"
            ? permission(params, mergeCall((params.toolCall ?? {}) as Json), ctx)
            : undefined,
        (method, params) => {
          if (method === "session/update") onUpdate((params.update ?? {}) as Json);
        },
      );
      connection = c;
      try {
        await c.request(
          "initialize",
          {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
            },
            clientInfo: { name: "diatomic", title: "Diatomic", version: "1" },
          },
          START_TIMEOUT_MS,
        );
        const [mcpCommand, ...mcpArgs] = ctx.mcp;
        const session = await c.request(
          "session/new",
          {
            cwd: ctx.cwd,
            mcpServers: [{ name: "diatomic", command: mcpCommand, args: mcpArgs, env: [] }],
          },
          START_TIMEOUT_MS,
        );
        setConfig(session.configOptions);
        const models = session.models as Json | undefined;
        oldModels = models
          ? {
              current: String(models.currentModelId ?? ""),
              choices: ((models.availableModels ?? []) as Json[]).map((m) => ({
                id: String(m.modelId),
                name: String(m.name ?? m.modelId),
              })),
            }
          : undefined;
        return { connection: c, id: String(session.sessionId) };
      } catch (error) {
        stop(c.child);
        opening = undefined;
        throw error;
      }
    })();
    return opening;
  };

  const select = (category: string) => config.find((o) => o.category === category);

  /** Move the session to the chosen model and effort, where the agent has them. */
  const apply = async (c: Connection, sessionId: string, choice: Choice) => {
    for (const [category, wanted] of [
      ["model", choice.model],
      ["thought_level", choice.effort],
    ] as const) {
      const option = select(category);
      if (option) {
        const value = wanted ?? defaults.get(option.id);
        // Changing the model can change the effort levels, so an old choice may not exist.
        if (!value || value === option.current || !option.choices.some((v) => v.id === value))
          continue;
        const result = await c.request(
          "session/set_config_option",
          { sessionId, configId: option.id, value },
          START_TIMEOUT_MS,
        );
        setConfig(result.configOptions);
      } else if (category === "model" && oldModels && wanted && wanted !== oldModels.current) {
        await c.request("session/set_model", { sessionId, modelId: wanted }, START_TIMEOUT_MS);
        oldModels.current = wanted;
      }
    }
  };

  return {
    async options(): Promise<AgentOptions> {
      await open();
      const levels = select("thought_level")?.choices ?? [];
      return {
        models: select("model")?.choices ?? oldModels?.choices ?? [],
        // Leaving the effort alone is always offered, so an agent's own "default" would repeat it.
        efforts: levels
          .filter((l) => l.id !== "default")
          .map((l) => ({ id: l.id, name: efforts([l.id])[0]?.name ?? l.name })),
        customModel: false,
      };
    },
    async run(prompt, choice, turn, signal) {
      const { connection: c, id: sessionId } = await open();
      if (signal.aborted) return;
      await apply(c, sessionId, choice);
      if (signal.aborted) return;
      const cancel = () => {
        c.notify("session/cancel", { sessionId });
        // An agent that doesn't stop when asked is stopped; the next turn starts a new session.
        const timer = setTimeout(() => stop(c.child), 5000);
        timer.unref();
        finished.finally(() => clearTimeout(timer)).catch(() => {});
      };
      events = turn;
      const finished = c.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: prompt }],
      });
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await finished;
        if (result.stopReason === "refusal") throw new Error(`${label} declined this request.`);
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        signal.removeEventListener("abort", cancel);
        events = undefined;
        calls.clear();
      }
    },
    close() {
      if (connection) stop(connection.child);
      connection = undefined;
      opening = undefined;
    },
  };
}
