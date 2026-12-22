import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentChatMessage } from "@diatomic-app/design";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acpSession, allows } from "./acp.js";
import { claudeEvents } from "./claude.js";
import { codexEvents } from "./codex.js";
import { createAgentHub, type HubAgent, type SavedChoice } from "./hub.js";
import { Snapshots } from "./snapshot.js";
import type { AgentSession, ToolCall, TurnEvents } from "./types.js";

const FAKE = fileURLToPath(new URL("./fake-acp-agent.mjs", import.meta.url));

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
const file = (name: string) => join(dir, name);

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "diatomic-agents-")));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(file("a.txt"), "one");
  writeFileSync(file(".gitignore"), "ignored.txt\n");
  git("add", ".");
  git("commit", "-qm", "base");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function recorder() {
  const seen: { text: string[]; tools: ToolCall[] } = { text: [""], tools: [] };
  const events: TurnEvents = {
    text: (t) => {
      seen.text[seen.text.length - 1] += t;
    },
    endText: () => {
      if (seen.text.at(-1)) seen.text.push("");
    },
    tool: (c) => seen.tools.push(c),
  };
  return { seen, events };
}

describe("Claude Code's output", () => {
  it("streams text once, and follows a file change", () => {
    const { seen, events } = recorder();
    const { state, handle } = claudeEvents(events);
    const block = (event: unknown) =>
      handle({ type: "stream_event", event, session_id: "abc", parent_tool_use_id: null });
    block({ type: "content_block_delta", delta: { type: "text_delta", text: "Editing " } });
    block({ type: "content_block_delta", delta: { type: "text_delta", text: "now." } });
    handle({ type: "assistant", message: { content: [{ type: "text", text: "Editing now." }] } });
    block({ type: "content_block_stop" });
    handle({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "/p/a.tsx" } }],
      },
    });
    handle({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    });
    handle({ type: "result", is_error: false, result: "Editing now." });
    expect(seen.text.filter(Boolean)).toEqual(["Editing now."]);
    expect(seen.tools).toEqual([
      { id: "t1", name: "Write", detail: "/p/a.tsx", path: "/p/a.tsx", status: "running" },
      { id: "t1", name: "Write", detail: "/p/a.tsx", path: "/p/a.tsx", status: "done" },
    ]);
    expect(state).toEqual({ session: "abc", finished: true });
  });

  it("reports being signed out once, as an error", () => {
    const { seen, events } = recorder();
    const { state, handle } = claudeEvents(events);
    handle({
      type: "assistant",
      error: "authentication_failed",
      message: { content: [{ type: "text", text: "Not signed in" }] },
    });
    handle({ type: "result", subtype: "success", is_error: true, result: "Not signed in" });
    expect(seen.text.filter(Boolean)).toEqual([]);
    expect(state.error).toBe("Not signed in");
  });
});

describe("Codex's output", () => {
  it("follows messages, commands, tools and file changes", () => {
    const { seen, events } = recorder();
    const { state, handle } = codexEvents(events);
    handle({ type: "thread.started", thread_id: "th" });
    handle({ type: "error", message: "Reconnecting... 1/5" });
    handle({
      type: "item.completed",
      item: {
        id: "i0",
        type: "file_change",
        changes: [{ path: "/p/b.tsx", kind: "add" }],
        status: "completed",
      },
    });
    handle({
      type: "item.completed",
      item: { id: "i1", type: "mcp_tool_call", tool: "design_scale", status: "failed" },
    });
    handle({ type: "item.completed", item: { id: "i2", type: "agent_message", text: "Done." } });
    handle({ type: "turn.completed", usage: {} });
    expect(seen.text.filter(Boolean)).toEqual(["Done."]);
    expect(seen.tools.map((t) => [t.name, t.path, t.status])).toEqual([
      ["edit", "/p/b.tsx", "done"],
      ["design_scale", undefined, "error"],
    ]);
    // It got through after the dropped connection, so there's no error to show.
    expect(state).toEqual({ thread: "th", finished: true });
  });

  it("keeps the reason a turn failed", () => {
    const { state, handle } = codexEvents(recorder().events);
    handle({ type: "turn.failed", error: { message: "Usage limit reached" } });
    expect(state.error).toBe("Usage limit reached");
  });
});

describe("what an agent may do without asking", () => {
  const edit = (path: string) => ({ kind: "edit", locations: [{ path }] });
  it.each([
    ["an edit in the project", edit("/p/src/a.tsx"), true],
    ["an edit outside it", edit("/p/../etc/x"), false],
    ["an edit in a folder with a similar name", edit("/project/a"), false],
    ["an edit that doesn't say where", { kind: "edit" }, false],
    ["reading in the project", { kind: "read", locations: [{ path: "/p/a" }] }, true],
    ["reading outside it", { kind: "read", locations: [{ path: "/home/me/.ssh/id" }] }, false],
    ["a command", { kind: "execute", title: "ls" }, false],
    ["a command that starts like a Diatomic tool", { kind: "execute", title: "diatomic x" }, false],
    ["a delete", { kind: "delete", locations: [{ path: "/p/a" }] }, false],
    ["a Diatomic tool", { kind: "other", title: "diatomic_component_check" }, true],
    ["another server's tool", { kind: "other", title: "mail_send" }, false],
  ])("%s", (_name, call, allowed) => {
    expect(allows(call, "/p", false)).toBe(allowed);
    expect(allows(call, "/p", true)).toBe(true);
  });
});

describe("an ACP agent", () => {
  let session: AgentSession;
  const ctx = () => ({ cwd: dir, mcp: ["diatomic", "mcp"], yolo: false });
  const run = async (prompt: string, model?: string) => {
    const { seen, events } = recorder();
    await session.run(prompt, model ? { model } : {}, events, new AbortController().signal);
    return { text: seen.text.filter(Boolean).join("|"), tools: seen.tools };
  };
  beforeEach(() => {
    session = acpSession(process.execPath, [FAKE], "Fake", ctx());
  });
  afterEach(() => session.close());

  it("lists its models, and goes back to its own default", async () => {
    expect((await session.options()).models).toEqual([
      { id: "small", name: "Small" },
      { id: "big", name: "Big" },
    ]);
    expect((await run("edit", "big")).text).toMatch(/^big/);
    expect((await run("edit")).text).toMatch(/^small/);
  });

  it("says yes to an edit once, and no to a command", async () => {
    const edit = await run("edit");
    expect(edit.text).toContain("once");
    expect(edit.tools.at(-1)).toMatchObject({ path: file("made.txt"), status: "done" });
    expect(existsSync(file("made.txt"))).toBe(true);
    expect((await run("command")).text).toContain("no");
  });

  it("stops a turn and stays usable", async () => {
    const controller = new AbortController();
    const { events } = recorder();
    const turn = session.run(
      "wait",
      {},
      { ...events, text: () => controller.abort() },
      controller.signal,
    );
    await turn;
    expect((await run("edit")).text).toContain("once");
  });

  it("passes on why it can't start", async () => {
    process.env.FAKE_SIGNED_OUT = "1";
    try {
      await expect(session.options()).rejects.toThrow("Sign in first.");
    } finally {
      delete process.env.FAKE_SIGNED_OUT;
    }
    expect((await session.options()).models).toHaveLength(2);
    const missing = acpSession(file("nope"), [], "Nope", ctx());
    await expect(missing.options()).rejects.toThrow(/ENOENT/);
  });
});

describe("undoing a turn", () => {
  it("puts back changed, created and deleted files, and leaves the repository alone", async () => {
    writeFileSync(file("mine.txt"), "not committed");
    git("add", "mine.txt");
    const status = git("status", "--porcelain");
    const objects = git("count-objects");
    const snapshots = new Snapshots(dir);
    const before = await snapshots.take();
    writeFileSync(file("a.txt"), "two");
    writeFileSync(file("new.txt"), "new");
    writeFileSync(file("ignored.txt"), "x");
    rmSync(file("mine.txt"));
    const changes = await snapshots.changes(before);
    expect(changes?.files.sort()).toEqual(["a.txt", "mine.txt", "new.txt"]);
    if (!changes) return;
    await snapshots.undo(changes);
    expect(readFileSync(file("a.txt"), "utf8")).toBe("one");
    expect(readFileSync(file("mine.txt"), "utf8")).toBe("not committed");
    expect(existsSync(file("new.txt"))).toBe(false);
    expect(existsSync(file("ignored.txt"))).toBe(true);
    expect(git("status", "--porcelain")).toBe(status);
    expect(git("count-objects")).toBe(objects);
    await snapshots.close();
  });

  it("sees a change made in the same second that keeps the file's size", async () => {
    const time = new Date(Date.now() - 60_000);
    git("config", "core.trustctime", "false");
    utimesSync(file("a.txt"), time, time);
    git("add", "a.txt");
    utimesSync(file(".git/index"), time, time);
    const snapshots = new Snapshots(dir);
    const before = await snapshots.take();
    writeFileSync(file("a.txt"), "two");
    utimesSync(file("a.txt"), time, time);
    expect((await snapshots.changes(before))?.files).toEqual(["a.txt"]);
    await snapshots.close();
  });

  it("keeps a file that changed again since", async () => {
    const snapshots = new Snapshots(dir);
    const before = await snapshots.take();
    writeFileSync(file("a.txt"), "agent");
    writeFileSync(file("b.txt"), "agent");
    const changes = await snapshots.changes(before);
    if (!changes) throw new Error("no changes");
    writeFileSync(file("a.txt"), "person");
    expect(await snapshots.undo(changes)).toEqual({ restored: ["b.txt"], skipped: ["a.txt"] });
    expect(readFileSync(file("a.txt"), "utf8")).toBe("person");
    await snapshots.close();
  });

  it("has nothing to undo without git", async () => {
    rmSync(file(".git"), { recursive: true });
    const snapshots = new Snapshots(dir);
    expect(await snapshots.take()).toBeUndefined();
    await snapshots.close();
  });
});

describe("the hub", () => {
  const setup = (run: AgentSession["run"], saved?: SavedChoice) => {
    const chat = new Map<string, AgentChatMessage>();
    const kept: SavedChoice[] = [];
    const opened: string[] = [];
    const agent = (id: string): HubAgent => ({
      id,
      label: id.toUpperCase(),
      open: () => {
        opened.push(id);
        return {
          options: async () => ({
            models: [{ id: "m1", name: "One" }],
            efforts: [],
            customModel: true,
          }),
          run,
          close: () => void opened.push(`${id} closed`),
        };
      },
    });
    const hub = createAgentHub({
      cwd: dir,
      agents: [agent("a"), agent("b")],
      ...(saved ? { saved } : {}),
      save: (c) => {
        kept.push(structuredClone(c));
      },
      status: () => {},
      chat: (m) => chat.set(m.id, m),
      activity: () => {},
    });
    const idle = async () => {
      do await new Promise((r) => setTimeout(r, 20));
      while (hub.status().busy);
    };
    return { hub, idle, kept, opened, log: () => [...chat.values()] };
  };

  it("runs prompts in order and offers to undo what they changed", async () => {
    const order: string[] = [];
    const { hub, idle, log } = setup(async (prompt, _choice, events) => {
      order.push(prompt);
      events.text(`did ${prompt}`);
      if (prompt === "one") writeFileSync(file("a.txt"), "changed");
    });
    hub.prompt({ prompt: "one", shown: "Do one" });
    hub.prompt({ prompt: "two" });
    await idle();
    expect(order).toEqual(["one", "two"]);
    expect(log()[0]).toMatchObject({ role: "user", text: "Do one" });
    const changes = log().filter((m) => m.role === "changes");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ files: ["a.txt"], undo: "ready" });
    await hub.undo(changes[0]?.id ?? "");
    expect(readFileSync(file("a.txt"), "utf8")).toBe("one");
    await expect(hub.undo(changes[0]?.id ?? "")).rejects.toThrow("any more");
    await hub.close();
  });

  it("starts a new conversation for a comment, after the turns before it", async () => {
    const { hub, idle, opened, log } = setup(async (prompt, _choice, events) => {
      events.text(`did ${prompt}`);
    });
    hub.prompt({ prompt: "one" });
    hub.prompt({ prompt: "two", shown: "Make it red", name: "Button", fresh: true });
    hub.prompt({ prompt: "three" });
    await idle();
    expect(opened).toEqual(["a", "a closed", "a"]);
    // The new chat shows once it starts, not in the middle of the one before it.
    expect(log().map((m) => m.text)).toEqual([
      "one",
      "did one",
      "New chat about Button",
      "Make it red",
      "did two",
      "three",
      "did three",
    ]);
    expect(log()[2]).toMatchObject({ role: "note", fresh: true });
    await hub.close();
  });

  it("stops the turn and what's waiting, and closes open tool calls", async () => {
    const ran: string[] = [];
    const { hub, idle, log } = setup(async (prompt, _choice, events, signal) => {
      ran.push(prompt);
      events.tool({ id: "x", name: "read", status: "running" });
      await new Promise<void>((done) => signal.addEventListener("abort", () => done()));
    });
    hub.prompt({ prompt: "one" });
    hub.prompt({ prompt: "two" });
    while (!ran.length) await new Promise((r) => setTimeout(r, 5));
    expect(hub.status()).toMatchObject({ busy: true, canStop: true, whileBusy: "queue" });
    hub.stop();
    await idle();
    expect(ran).toEqual(["one"]);
    expect(log().filter((m) => m.status === "streaming")).toEqual([]);
    expect(log().at(-1)).toMatchObject({ role: "note", text: "Stopped." });
    await hub.close();
  });

  it("shows why a turn failed", async () => {
    const { hub, idle, log } = setup(async () => {
      throw new Error("Usage limit reached");
    });
    hub.prompt({ prompt: "one" });
    await idle();
    expect(log().at(-1)).toMatchObject({ status: "error", text: "Usage limit reached" });
    await hub.close();
  });

  it("remembers each agent's model, and refuses one that isn't an id", async () => {
    let used: unknown;
    const { hub, idle, kept } = setup(
      async (_prompt, choice) => {
        used = choice;
      },
      { agent: "b", choices: { b: { model: "m1" } } },
    );
    expect(hub.status()).toMatchObject({ agent: "b" });
    await hub.select({ agent: "a", model: "m1", effort: "high" });
    expect(hub.status().label).toBe("A · One · High");
    expect(kept.at(-1)).toEqual({
      agent: "a",
      choices: { a: { model: "m1", effort: "high" }, b: { model: "m1" } },
    });
    await expect(hub.select({ agent: "a", model: "--yolo" })).rejects.toThrow("valid model");
    await expect(hub.select({ agent: "zzz" })).rejects.toThrow("installed");
    await hub.select({ agent: "a", model: "" });
    hub.prompt({ prompt: "one" });
    await idle();
    expect(used).toEqual({ effort: "high" });
    await hub.close();
  });
});
