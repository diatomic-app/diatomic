import { designQuestion, inProject, lineDiff, type Mode, type Question } from "./ask.js";
import { stop } from "./process.js";
import { Connection } from "./rpc.js";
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

const DIATOMIC_TOOL = /^(?:mcp__)?diatomic(?:__|_|[-/.: ])/;
const MCP_TOOL_TITLE = /^MCP Tool (\S+)$/;

/**
 * The Diatomic MCP tool name for a call, if it is one. Most agents send `kind: "other"` with the
 * server prefix (`diatomic_<tool>`), while Antigravity CLI sends `kind: "execute"` with
 * `title: "MCP Tool <tool>"` (no server prefix), so those are checked against `knownTools`.
 */
function diatomicToolName(call: Json, knownTools?: readonly string[]): string | undefined {
  const kind = String(call.kind ?? "other");
  const title = String(call.title ?? "");
  if (kind === "other" && DIATOMIC_TOOL.test(title)) {
    return title.replace(DIATOMIC_TOOL, "");
  }
  if ((kind === "execute" || kind === "other") && knownTools?.length) {
    const match = MCP_TOOL_TITLE.exec(title);
    if (!match?.[1]) return undefined;
    const rawInput = call.rawInput as Json | undefined;
    const server = rawInput?.ServerName ?? rawInput?.serverName;
    if (typeof server === "string" && server !== "diatomic") return undefined;
    const name = match[1];
    return knownTools.includes(name) ? name : undefined;
  }
  return undefined;
}

/**
 * Whether to allow a call the agent asks about in auto mode. Reading, and changing files in the project, go
 * ahead. Commands, deletes and anything outside the project don't.
 */
export function allows(
  call: Json,
  cwd: string,
  yolo: boolean,
  knownTools?: readonly string[],
): boolean {
  if (yolo) return true;
  if (diatomicToolName(call, knownTools)) return true;
  const kind = String(call.kind ?? "other");
  const paths = pathsOf(call);
  const inside = paths.every((p) => inProject(cwd, p));
  if (READS.has(kind)) return inside;
  return kind === "edit" && paths.length > 0 && inside;
}

/** Kinds of call that change files. */
const CHANGES = new Set(["edit", "delete", "move"]);

/**
 * What to ask the person about a call in ask mode: a question, or a straight yes or no. Looking
 * around the project is a yes, and anything outside it is a no.
 */
export function questionFor(call: Json, ctx: SessionContext): Question | boolean {
  const kind = String(call.kind ?? "other");
  const title = String(call.title ?? "");
  const paths = pathsOf(call);
  if (!ctx.yolo && !paths.every((p) => inProject(ctx.cwd, p))) return false;
  if (READS.has(kind)) return true;
  const diatomicName = diatomicToolName(call, ctx.tools);
  if (diatomicName) {
    // Some agents add to the name, such as the server's title.
    const tool = ctx.writeTools.find((w) => diatomicName.startsWith(w)) ?? diatomicName;
    return designQuestion(tool, call.rawInput as Json | undefined, ctx.writeTools);
  }
  if (CHANGES.has(kind)) {
    // Without a path there's no telling whether it's in the project.
    if (!paths.length && !ctx.yolo) return false;
    const diffs = ((Array.isArray(call.content) ? call.content : []) as Json[])
      .filter((c) => c.type === "diff")
      .map((c) => lineDiff(String(c.oldText ?? ""), String(c.newText ?? "")));
    return {
      kind: "edit",
      detail: `${kind === "edit" ? "" : `${kind} `}${paths.join(", ") || title}`,
      ...(diffs.length ? { diff: diffs.join("\n") } : {}),
    };
  }
  return { kind: kind === "execute" ? "command" : "tool", detail: title };
}

async function permission(
  params: Json,
  call: Json,
  ctx: SessionContext,
  mode: Mode,
  ask: TurnEvents["ask"] | undefined,
): Promise<Json> {
  const options = (params.options ?? []) as Json[];
  const pick = (kinds: string[]) =>
    kinds.map((k) => options.find((o) => o.kind === k)).find((o) => o !== undefined);
  let yes = mode === "auto" && allows(call, ctx.cwd, ctx.yolo, ctx.tools);
  if (mode === "ask") {
    const question = questionFor(call, ctx);
    yes = typeof question === "boolean" ? question : ((await ask?.(question)) ?? false);
  }
  // Only ever for this one call, so a yes never outlives it in the agent's own settings.
  const option = pick(yes ? ["allow_once"] : ["reject_once", "reject_always"]);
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

/** How to make an agent ask, where it doesn't by itself. */
export interface AcpAsking {
  /** Environment for the agent in ask mode. Changing mode restarts it, and loads the session. */
  env?: (ctx: SessionContext) => Record<string, string>;
  /** The session mode, of those the agent offers, in which it asks. */
  sessionMode?: string;
}

/** An agent that speaks the Agent Client Protocol: one process, one session, many turns. */
export function acpSession(
  command: string,
  args: string[],
  label: string,
  ctx: SessionContext,
  asking: AcpAsking = {},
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
  let mode: Mode = "auto";
  /** The mode the running process was started for. */
  let startedFor: Mode = "auto";
  /** The conversation, to load again after a restart. */
  let last: string | undefined;
  let sessionModes: { own: string; current: string; ids: string[] } | undefined;
  /** Calls the person or the rules have answered, in this turn. */
  const answered = new Set<string>();
  let unasked = "";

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
      if (
        mode === "ask" &&
        call.status === "completed" &&
        CHANGES.has(String(call.kind)) &&
        !answered.has(String(call.toolCallId)) &&
        !unasked
      ) {
        unasked = path ?? String(call.title ?? "a file");
        if (connection && last) connection.notify("session/cancel", { sessionId: last });
      }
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
    if (opening && asking.env && startedFor !== mode) {
      if (connection) stop(connection.child);
      opening = undefined;
    }
    opening ??= (async () => {
      defaults.clear();
      startedFor = mode;
      const c = new Connection(
        command,
        args,
        ctx.cwd,
        label,
        mode === "ask" ? (asking.env?.(ctx) ?? {}) : {},
        (method, params) => {
          if (method !== "session/request_permission") return undefined;
          const call = mergeCall((params.toolCall ?? {}) as Json);
          answered.add(String(call.toolCallId));
          return permission(params, call, ctx, mode, events?.ask);
        },
        (method, params) => {
          if (method === "session/update") onUpdate((params.update ?? {}) as Json);
        },
      );
      connection = c;
      try {
        const about = await c.request(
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
        const setup = {
          cwd: ctx.cwd,
          mcpServers: [{ name: "diatomic", command: mcpCommand, args: mcpArgs, env: [] }],
        };
        const canLoad = (about.agentCapabilities as Json | undefined)?.loadSession === true;
        // A conversation that can't be loaded again starts over, rather than stopping the chat.
        const loaded =
          last && canLoad
            ? await c
                .request("session/load", { sessionId: last, ...setup }, START_TIMEOUT_MS)
                .catch(() => undefined)
            : undefined;
        const session = loaded ?? (await c.request("session/new", setup, START_TIMEOUT_MS));
        if (!loaded) last = String(session.sessionId);
        const modes = session.modes as Json | undefined;
        const current = String(modes?.currentModeId ?? "");
        sessionModes = modes
          ? {
              own: current,
              current,
              ids: ((modes.availableModes ?? []) as Json[]).map((m) => String(m.id)),
            }
          : undefined;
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
        return { connection: c, id: last as string };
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
    const wanted = mode === "ask" ? asking.sessionMode : sessionModes?.own;
    if (
      sessionModes &&
      wanted &&
      wanted !== sessionModes.current &&
      sessionModes.ids.includes(wanted)
    ) {
      await c.request("session/set_mode", { sessionId, modeId: wanted }, START_TIMEOUT_MS);
      sessionModes.current = wanted;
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
      mode = choice.mode ?? "auto";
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
        if (unasked)
          throw new Error(
            `${label} changed ${unasked} without asking, so it was stopped. Its own settings may allow that. You can undo the change below.`,
          );
        if (result.stopReason === "refusal") throw new Error(`${label} declined this request.`);
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        signal.removeEventListener("abort", cancel);
        events = undefined;
        calls.clear();
        answered.clear();
        unasked = "";
      }
    },
    close() {
      if (connection) stop(connection.child);
      connection = undefined;
      opening = undefined;
    },
  };
}
