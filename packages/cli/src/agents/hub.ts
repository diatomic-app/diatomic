import type {
  AgentAuthState,
  AgentChatMessage,
  AgentChoices,
  AgentLoginInput,
  AgentPrompt,
  AgentSelection,
  AgentStatus,
} from "@diatomic-app/design";
import { ASK_NOTE, type Mode, type Question } from "./ask.js";
import type { InstalledAgent } from "./registry.js";
import { Snapshots, type TurnChanges } from "./snapshot.js";
import {
  type AgentOptions,
  type AgentSession,
  type Choice,
  EFFORT_NAMES,
  type SessionContext,
} from "./types.js";

/** One agent the preview's chat can use. */
export interface HubAgent {
  id: string;
  label: string;
  version?: string;
  /** False for an agent that has no way to ask before it changes files. */
  asks?: boolean;
  open(): AgentSession;
}

/** The last agent used, with the model and effort chosen for each. */
export interface SavedChoice {
  agent?: string;
  mode?: Mode;
  choices?: Record<string, Choice>;
}

/** Optional credential management hooks for the built-in Diatomic provider. */
export interface HubAuth {
  initialSource?: "env" | "saved" | "ant" | "none";
  state(): Promise<AgentAuthState>;
  fetchModels?(
    input: AgentLoginInput,
  ): Promise<{ models: Array<{ id: string; name: string }>; error?: string }>;
  login(input: AgentLoginInput): Promise<HubAgent | undefined>;
  logout(provider?: string): Promise<HubAgent | undefined>;
}

export interface HubOptions {
  cwd: string;
  agents: HubAgent[];
  saved?: SavedChoice;
  save?: (choice: SavedChoice) => void | Promise<void>;
  status: (status: AgentStatus) => void;
  chat: (message: AgentChatMessage) => void;
  activity: (activity: { tool: string; args: unknown; done: boolean }) => void;
  auth?: HubAuth;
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
  let mode: Mode = options.saved?.mode === "ask" ? "ask" : "auto";
  /** Edits in this turn go ahead without asking again. */
  let allowEdits = false;
  /** A message typed in place of an answer runs next, so the turn it stops isn't "Stopped". */
  let redirected = false;
  /** The status from before the agent asked. */
  let resumeLabel = "";
  const questions = new Map<string, { question: Question; answer: (yes: boolean) => void }>();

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
  let authSource: "env" | "saved" | "ant" | "none" | undefined = options.auth?.initialSource;
  const status = (): AgentStatus => ({
    connected: Boolean(active),
    busy: Boolean(controller),
    label: controller ? label : active ? using(active) : "",
    ...(active ? { agent: active.id } : {}),
    mode,
    ...(questions.size ? { waiting: true } : {}),
    ...(authSource ? { authSource } : {}),
    ...(options.auth || agents.length > 0 ? { canConfigure: true } : {}),
    whileBusy: "queue",
    canStop: Boolean(controller),
  });
  const report = (text = label) => {
    label = text;
    options.status(status());
  };
  const say = (message: Omit<AgentChatMessage, "createdAt">) =>
    options.chat({ ...message, createdAt: new Date().toISOString() });

  const save = () => options.save?.({ ...(active ? { agent: active.id } : {}), mode, choices });

  const ask = (
    question: Question,
    signal: AbortSignal,
    withdrawn?: AbortSignal,
  ): Promise<boolean> => {
    // Only edits: a yes to those says nothing about running a command.
    if (question.kind === "edit" && (allowEdits || mode === "auto")) return Promise.resolve(true);
    if (signal.aborted || withdrawn?.aborted) return Promise.resolve(false);
    return new Promise((done) => {
      const id = nextId("q");
      if (!questions.size) resumeLabel = label;
      const show = (answer: "waiting" | "yes" | "no") =>
        say({
          id,
          role: "ask",
          text: shorten(question.detail, options.cwd, 2000),
          ask: question.kind,
          answer,
          ...(question.diff ? { diff: question.diff } : {}),
        });
      const answer = (yes: boolean) => {
        if (!questions.delete(id)) return;
        signal.removeEventListener("abort", no);
        withdrawn?.removeEventListener("abort", no);
        show(yes ? "yes" : "no");
        report(questions.size ? label : resumeLabel);
        done(yes);
      };
      const no = () => answer(false);
      questions.set(id, { question, answer });
      signal.addEventListener("abort", no, { once: true });
      withdrawn?.addEventListener("abort", no, { once: true });
      show("waiting");
      report("Waiting for you");
    });
  };
  const allowWaitingEdits = () => {
    for (const q of [...questions.values()]) if (q.question.kind === "edit") q.answer(true);
  };
  const sayPrompt = (input: AgentPrompt) =>
    say({ id: nextId("u"), role: "user", text: input.shown ?? input.prompt, status: "done" });
  /** Prompts that show in the chat once they run: a new conversation, and what follows it. */
  const unsaid = new Set<AgentPrompt>();

  const turn = async (agent: HubAgent, input: AgentPrompt, signal: AbortSignal) => {
    if (mode === "ask" && agent.asks === false) {
      say({
        id: nextId("e"),
        role: "assistant",
        text: `${agent.label} has no way to ask before it changes files. Switch to Auto, or pick another agent.`,
        status: "error",
      });
      return;
    }
    allowEdits = false;
    redirected = false;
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
        mode === "ask" ? `${input.prompt}\n\n${ASK_NOTE}` : input.prompt,
        { ...choices[agent.id], mode },
        {
          ask: (question, withdrawn) => ask(question, signal, withdrawn),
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
    else if (signal.aborted && !redirected)
      say({ id: nextId("s"), role: "note", text: "Stopped." });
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

  const setBuiltin = (builtin: HubAgent | undefined) => {
    const old = sessions.get("diatomic");
    if (old) {
      old.close();
      sessions.delete("diatomic");
    }
    const idx = agents.findIndex((a) => a.id === "diatomic");
    if (builtin) {
      if (idx >= 0) agents[idx] = builtin;
      else agents.push(builtin);
    } else if (idx >= 0) {
      agents.splice(idx, 1);
    }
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
    const auth = options.auth ? await options.auth.state() : undefined;
    if (auth) authSource = auth.source;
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
      ...(auth ? { auth } : {}),
    };
  };

  return {
    status,
    describe,
    /** Fetch available models for a provider/key in the preview setup wizard. */
    async fetchModels(input: AgentLoginInput) {
      if (!options.auth?.fetchModels) return { models: [], error: "Model lookup isn't available." };
      return options.auth.fetchModels(input);
    },
    /** Save credentials for the built-in Diatomic agent and switch to it. */
    async login(input: AgentLoginInput): Promise<AgentChoices> {
      if (!options.auth) throw new Error("Login isn't available here.");
      const builtin = await options.auth.login(input);
      setBuiltin(builtin);
      if (builtin) {
        delete choices.diatomic;
        active = builtin;
        await save();
      }
      const described = await describe(builtin?.id ?? active?.id);
      if (!controller) report("");
      return described;
    },
    /** Remove saved credentials for one provider (or all when omitted). */
    async logout(provider?: string): Promise<AgentChoices> {
      if (!options.auth) throw new Error("Logout isn't available here.");
      const builtin = await options.auth.logout(provider);
      setBuiltin(builtin);
      if (!builtin && active?.id === "diatomic") {
        active = agents[0];
        await save();
      }
      const described = await describe(active?.id);
      if (!controller) report("");
      return described;
    },
    /** Queue a prompt. It runs once the turns before it are done. */
    prompt(input: AgentPrompt): void {
      if (!active) return;
      // Typed in place of an answer: that's a no, with what to do instead.
      if (questions.size && !input.fresh) {
        sayPrompt(input);
        queue.unshift(input);
        redirected = true;
        controller?.abort();
        return;
      }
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
      await save();
      const described = await describe(agent.id);
      // While a turn runs, the status is about that turn.
      if (!controller) report("");
      return described;
    },
    /** Auto or ask. A turn that already runs in ask mode stops asking about edits in auto. */
    async setMode(next: Mode): Promise<void> {
      mode = next;
      if (mode === "auto") allowWaitingEdits();
      report();
      await save();
    },
    /** Answer a waiting question. "all" also says yes to the other edits in this turn. */
    answer(id: string, reply: "yes" | "all" | "no"): void {
      const waiting = questions.get(id);
      if (!waiting) throw new Error("That question isn't waiting any more.");
      if (reply === "all") allowEdits = true;
      waiting.answer(reply !== "no");
      if (reply === "all") allowWaitingEdits();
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
export function hubAgents(installed: InstalledAgent[], ctx: SessionContext): HubAgent[] {
  return installed.map(({ agent, path, version }) => ({
    id: agent.id,
    label: agent.label,
    ...(version ? { version } : {}),
    asks: agent.asks,
    open: () => agent.open(path, ctx),
  }));
}

/** A file or command in one short line, with project files relative to the project. */
function shorten(detail: string, cwd: string, max = 120): string {
  const flat = detail.split(`${cwd}/`).join("").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
