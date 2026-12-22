import type {
  AgentChatMessage,
  AgentChoices,
  AgentPrompt,
  AgentSelection,
  AgentStatus,
} from "@diatomic-app/design";
import type { InstalledAgent } from "./registry.js";
import { Snapshots, type TurnChanges } from "./snapshot.js";
import { type AgentOptions, type AgentSession, type Choice, EFFORT_NAMES } from "./types.js";

/** One agent the preview's chat can use. */
export interface HubAgent {
  id: string;
  label: string;
  version?: string;
  open(): AgentSession;
}

/** The last agent used, with the model and effort chosen for each. */
export interface SavedChoice {
  agent?: string;
  choices?: Record<string, Choice>;
}

export interface HubOptions {
  cwd: string;
  agents: HubAgent[];
  saved?: SavedChoice;
  save?: (choice: SavedChoice) => void | Promise<void>;
  status: (status: AgentStatus) => void;
  chat: (message: AgentChatMessage) => void;
  activity: (activity: { tool: string; args: unknown; done: boolean }) => void;
}

/** A model id or effort level is passed to a command, so it has to look like one. */
const ID = /^[\w][\w.:/@[\]+-]{0,199}$/;

/**
 * Runs the preview chat's prompts with the agent the person picked, one turn at a time, and
 * keeps the preview's transcript and status up to date.
 */
export function createAgentHub(options: HubOptions) {
  const { agents } = options;
  const sessions = new Map<string, AgentSession>();
  const choices: Record<string, Choice> = { ...options.saved?.choices };
  let active = agents.find((a) => a.id === options.saved?.agent) ?? agents[0];
  const snapshots = new Snapshots(options.cwd);
  const undoable = new Map<string, TurnChanges>();
  const queue: AgentPrompt[] = [];
  let controller: AbortController | undefined;
  let label = "";
  let sequence = 0;
  let undoing = false;

  const nextId = (kind: string) => `${kind}-${Date.now()}-${++sequence}`;
  const session = (agent: HubAgent) => {
    let s = sessions.get(agent.id);
    if (!s) {
      s = agent.open();
      sessions.set(agent.id, s);
    }
    return s;
  };
  /** Names for the ids in use, once an agent has said what it offers. */
  const names = new Map<string, string>();
  const using = (agent: HubAgent) => {
    const { model, effort } = choices[agent.id] ?? {};
    return [
      agent.label,
      ...(model ? [names.get(`${agent.id} ${model}`) ?? model] : []),
      ...(effort ? [EFFORT_NAMES[effort] ?? effort] : []),
    ].join(" · ");
  };
  const status = (): AgentStatus => ({
    connected: Boolean(active),
    busy: Boolean(controller),
    label: controller ? label : active ? using(active) : "",
    ...(active ? { agent: active.id } : {}),
    whileBusy: "queue",
    canStop: Boolean(controller),
  });
  const report = (text = label) => {
    label = text;
    options.status(status());
  };
  const say = (message: Omit<AgentChatMessage, "createdAt">) =>
    options.chat({ ...message, createdAt: new Date().toISOString() });

  const sayPrompt = (input: AgentPrompt) =>
    say({ id: nextId("u"), role: "user", text: input.shown ?? input.prompt, status: "done" });
  /** Prompts that show in the chat once they run: a new conversation, and what follows it. */
  const unsaid = new Set<AgentPrompt>();

  const turn = async (agent: HubAgent, input: AgentPrompt, signal: AbortSignal) => {
    const before = await snapshots.take();
    let messageId = "";
    let text = "";
    const endText = () => {
      if (messageId) say({ id: messageId, role: "assistant", text: text.trim(), status: "done" });
      messageId = "";
      text = "";
    };
    // Calls left open when a turn is stopped would look as if they were still going.
    const running = new Map<string, { tool: string; text: string; path?: string }>();
    // Ids are only unique within one agent's turn.
    const callIds = new Map<string, string>();
    let failure = "";
    try {
      report(`${agent.label} is thinking…`);
      await session(agent).run(
        input.prompt,
        choices[agent.id] ?? {},
        {
          text(delta) {
            // Text that starts with blank lines isn't a message yet.
            if (!messageId && !delta.trim()) return;
            if (!messageId) {
              messageId = nextId("a");
              report(`${agent.label} is responding…`);
            }
            text += delta;
            say({ id: messageId, role: "assistant", text, status: "streaming" });
          },
          endText,
          tool(call) {
            endText();
            let id = callIds.get(call.id);
            if (!id) {
              id = nextId("t");
              callIds.set(call.id, id);
            }
            const done = call.status !== "running";
            const detail = shorten(call.detail ?? "", options.cwd);
            if (done) running.delete(id);
            else {
              running.set(id, {
                tool: call.name,
                text: detail,
                ...(call.path ? { path: call.path } : {}),
              });
              report(`${agent.label}: ${call.name}…`);
            }
            say({
              id,
              role: "tool",
              tool: call.name,
              text: detail,
              status: call.status === "error" ? "error" : done ? "done" : "streaming",
            });
            if (call.path) options.activity({ tool: call.name, args: { path: call.path }, done });
          },
        },
        signal,
      );
    } catch (error) {
      failure = (error as Error).message;
    }
    endText();
    for (const [id, call] of running) {
      say({ id, role: "tool", tool: call.tool, text: call.text, status: "error" });
      if (call.path) options.activity({ tool: call.tool, args: { path: call.path }, done: true });
    }
    if (failure) say({ id: nextId("e"), role: "assistant", text: failure, status: "error" });
    else if (signal.aborted) say({ id: nextId("s"), role: "note", text: "Stopped." });
    const changed = await snapshots.changes(before);
    if (changed) {
      const id = nextId("c");
      undoable.set(id, changed);
      say({ id, role: "changes", text: "", files: changed.files.slice(0, 50), undo: "ready" });
    }
  };

  const drain = async () => {
    if (controller || undoing) return;
    let next = queue.shift();
    while (next) {
      const agent = active;
      if (!agent) break;
      controller = new AbortController();
      if (next.fresh) {
        // A new conversation, with every agent: none of them carries on from the last one.
        for (const s of sessions.values()) s.close();
        sessions.clear();
        say({
          id: nextId("n"),
          role: "note",
          text: next.name ? `New chat about ${next.name}` : "New chat",
          fresh: true,
        });
      }
      if (unsaid.delete(next)) sayPrompt(next);
      try {
        await turn(agent, next, controller.signal);
      } finally {
        controller = undefined;
      }
      next = queue.shift();
    }
    report("");
  };

  const describe = async (id?: string): Promise<AgentChoices> => {
    const agent = agents.find((a) => a.id === id) ?? active;
    let found: AgentOptions = { models: [], efforts: [], customModel: false };
    let error = "";
    if (agent) {
      try {
        found = await session(agent).options();
        for (const m of found.models) names.set(`${agent.id} ${m.id}`, m.name);
      } catch (e) {
        error = (e as Error).message;
      }
    }
    const choice = agent ? (choices[agent.id] ?? {}) : {};
    return {
      agents: agents.map((a) => ({
        id: a.id,
        name: a.label,
        ...(a.version ? { version: a.version } : {}),
      })),
      ...(active ? { active: active.id } : {}),
      ...(agent ? { shown: agent.id } : {}),
      ...(choice.model ? { model: choice.model } : {}),
      ...(choice.effort ? { effort: choice.effort } : {}),
      ...found,
      ...(error ? { error } : {}),
    };
  };

  return {
    status,
    describe,
    /** Queue a prompt. It runs once the turns before it are done. */
    prompt(input: AgentPrompt): void {
      if (!active) return;
      if (input.fresh || unsaid.size) unsaid.add(input);
      else sayPrompt(input);
      queue.push(input);
      void drain();
    },
    /** Stop the turn that's running, and drop the ones waiting behind it. */
    stop(): void {
      queue.length = 0;
      unsaid.clear();
      controller?.abort();
    },
    async select(selection: AgentSelection): Promise<AgentChoices> {
      const agent = agents.find((a) => a.id === selection.agent);
      if (!agent) throw new Error("That agent isn't installed.");
      const choice: Choice = { ...choices[agent.id] };
      for (const key of ["model", "effort"] as const) {
        const value = selection[key];
        if (value === undefined) continue;
        if (value === "") delete choice[key];
        else if (ID.test(value)) choice[key] = value;
        else throw new Error(`That isn't a valid ${key}.`);
      }
      choices[agent.id] = choice;
      active = agent;
      await options.save?.({ agent: agent.id, choices });
      const described = await describe(agent.id);
      // While a turn runs, the status is about that turn.
      if (!controller) report("");
      return described;
    },
    /** Put back the files a turn changed. */
    async undo(id: string): Promise<{ restored: string[]; skipped: string[] }> {
      const changes = undoable.get(id);
      if (!changes) throw new Error("That change can't be undone any more.");
      if (controller || undoing) throw new Error("Wait for the agent to finish first.");
      undoing = true;
      try {
        const result = await snapshots.undo(changes);
        undoable.delete(id);
        say({
          id,
          role: "changes",
          text: result.skipped.length
            ? `Kept ${result.skipped.join(", ")}: changed again since.`
            : "",
          files: result.restored,
          undo: "done",
        });
        return result;
      } finally {
        undoing = false;
        void drain();
      }
    },
    async close(): Promise<void> {
      queue.length = 0;
      controller?.abort();
      for (const s of sessions.values()) s.close();
      await snapshots.close();
    },
  };
}

export type AgentHub = ReturnType<typeof createAgentHub>;

/** Installed agents, ready for the hub. */
export function hubAgents(
  installed: InstalledAgent[],
  ctx: { cwd: string; mcp: string[]; yolo: boolean },
): HubAgent[] {
  return installed.map(({ agent, path, version }) => ({
    id: agent.id,
    label: agent.label,
    ...(version ? { version } : {}),
    open: () => agent.open(path, ctx),
  }));
}

/** A file or command in one short line, with project files relative to the project. */
function shorten(detail: string, cwd: string): string {
  const flat = detail.split(`${cwd}/`).join("").replace(/\s+/g, " ").trim();
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
}
