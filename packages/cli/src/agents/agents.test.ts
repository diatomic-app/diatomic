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
import { acpSession, allows, questionFor } from "./acp.js";
import { designQuestion, lineDiff, type Question } from "./ask.js";
import { claudeAnswers, claudeEvents, claudeQuestion } from "./claude.js";
import { codexEvents, codexQuestion } from "./codex.js";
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
    ask: async () => false,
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

  it("allows Antigravity-style MCP Tool calls only for known Diatomic tools", () => {
    const tools = ["project_context", "brand_get", "component_data"];
    expect(allows({ kind: "execute", title: "MCP Tool project_context" }, "/p", false, tools)).toBe(
      true,
    );
    expect(allows({ kind: "execute", title: "MCP Tool mail_send" }, "/p", false, tools)).toBe(
      false,
    );
    expect(
      allows(
        { kind: "execute", title: "MCP Tool project_context", rawInput: { ServerName: "other" } },
        "/p",
        false,
        tools,
      ),
    ).toBe(false);
    expect(allows({ kind: "execute", title: "MCP Tool project_context" }, "/p", false)).toBe(false);
  });
});

describe("what ask mode asks about", () => {
  const ctx = {
    cwd: "/p",
    mcp: [],
    yolo: false,
    writeTools: ["theme_set"],
    tools: ["theme_set", "component_list", "project_context"],
  };
  it("shows the lines that change", () => {
    expect(lineDiff("a\nb\nc\n", "a\nB\nc\n")).toBe("-b\n+B");
    expect(lineDiff("", "x\ny\n")).toBe("+x\n+y");
    expect(lineDiff("", "x\n".repeat(70)).split("\n").at(-1)).toBe(" … 10 more lines");
  });
  it("asks an ACP agent's edits, commands and design changes", () => {
    const path = "/p/a.tsx";
    const content = [{ type: "diff", path, oldText: "a", newText: "b" }];
    expect(questionFor({ kind: "edit", content }, ctx)).toEqual({
      kind: "edit",
      detail: path,
      diff: "-a\n+b",
    });
    expect(questionFor({ kind: "execute", title: "ls" }, ctx)).toEqual({
      kind: "command",
      detail: "ls",
    });
    expect(questionFor({ kind: "other", title: "diatomic_theme_set" }, ctx)).toMatchObject({
      kind: "edit",
    });
    expect(questionFor({ kind: "other", title: "diatomic_component_list" }, ctx)).toBe(true);
    expect(questionFor({ kind: "execute", title: "MCP Tool project_context" }, ctx)).toBe(true);
    expect(questionFor({ kind: "execute", title: "MCP Tool theme_set" }, ctx)).toMatchObject({
      kind: "edit",
    });
    expect(questionFor({ kind: "execute", title: "MCP Tool mail_send" }, ctx)).toEqual({
      kind: "command",
      detail: "MCP Tool mail_send",
    });
    expect(questionFor({ kind: "other", title: "mail_send" }, ctx)).toMatchObject({ kind: "tool" });
  });
  it("asks about a design tool only when it changes something", () => {
    const writes = ["theme_set", "design_export"];
    expect(designQuestion("component_list", {}, writes)).toBe(true);
    expect(designQuestion("theme_set", { radius: 9 }, writes)).toMatchObject({
      detail: "theme_set (radius: 9)",
    });
    expect(designQuestion("design_export", { react: true }, writes)).toBe(true);
    expect(designQuestion("design_export", { save: true }, writes)).toMatchObject({ kind: "edit" });
    expect(designQuestion("brand_infer", { name: "A" }, ["brand_infer"])).toBe(true);
    const change = { changes: [{ find: "a", replace: "b", files: "src" }] };
    expect(designQuestion("source_change", change, ["source_change"])).toEqual({
      kind: "edit",
      detail: "src",
      diff: "-a\n+b",
    });
    expect(designQuestion("source_change", { ...change, dryRun: true }, ["source_change"])).toBe(
      true,
    );
    // OpenCode asks before it says what the arguments are.
    expect(designQuestion("design_export", {}, writes)).toMatchObject({ kind: "edit" });
  });
  it("never offers a change outside the project", () => {
    for (const path of ["/etc/x", "/p/../q", "/project/a"]) {
      expect(questionFor({ kind: "edit", locations: [{ path }] }, ctx)).toBe(false);
      expect(claudeQuestion("Write", { file_path: path, content: "" }, ctx)).toBe(false);
      const item = { changes: [{ path, kind: { type: "add" }, diff: "" }] };
      expect(codexQuestion("item/fileChange/requestApproval", {}, item, ctx)).toBe(false);
    }
    expect(questionFor({ kind: "edit" }, ctx)).toBe(false);
    expect(codexQuestion("item/fileChange/requestApproval", {}, undefined, ctx)).toBe(false);
  });
  it("shows Codex's change and command plainly", () => {
    const item = {
      changes: [{ path: "/p/a", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-a\n+b\n" }],
    };
    expect(codexQuestion("item/fileChange/requestApproval", {}, item, ctx)).toMatchObject({
      diff: "-a\n+b",
    });
    const params = { command: "/bin/bash -lc 'touch c.txt'" };
    expect(codexQuestion("item/commandExecution/requestApproval", params, {}, ctx)).toEqual({
      kind: "command",
      detail: "touch c.txt",
    });
  });
  it("answers Claude Code, unless it takes the question back", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const io = { send: (m: Record<string, unknown>) => sent.push(m), end() {} };
    const asked: Question[] = [];
    let settle = (_yes: boolean) => {};
    const ask = (q: Question) => {
      asked.push(q);
      return new Promise<boolean>((done) => {
        settle = done;
      });
    };
    const answer = claudeAnswers({ ...recorder().events, ask }, ctx);
    const request = (id: string, tool_name: string, input: unknown) =>
      answer(
        {
          type: "control_request",
          request_id: id,
          request: { subtype: "can_use_tool", tool_name, input },
        },
        io,
      );
    request("1", "Bash", { command: "ls" });
    settle(true);
    await new Promise((r) => setTimeout(r));
    expect(sent.pop()).toMatchObject({
      response: {
        request_id: "1",
        response: { behavior: "allow", updatedInput: { command: "ls" } },
      },
    });
    request("2", "Write", { file_path: "/etc/x", content: "" });
    expect(sent.pop()).toMatchObject({ response: { response: { behavior: "deny" } } });
    request("3", "Bash", { command: "ls" });
    answer({ type: "control_cancel_request", request_id: "3" }, io);
    settle(false);
    await new Promise((r) => setTimeout(r));
    expect(sent).toEqual([]);
    expect(asked).toHaveLength(2);
  });
});

describe("an ACP agent", () => {
  let session: AgentSession;
  const ctx = () => ({
    cwd: dir,
    mcp: ["diatomic", "mcp"],
    yolo: false,
    writeTools: ["theme_set"],
  });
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

  it("asks in ask mode, and does what the answer says", async () => {
    const asked: Question[] = [];
    const turn = async (prompt: string, yes: boolean) => {
      const { seen, events } = recorder();
      const ask = async (q: Question) => {
        asked.push(q);
        return yes;
      };
      const signal = new AbortController().signal;
      await session.run(prompt, { mode: "ask" }, { ...events, ask }, signal);
      return seen.text.join("");
    };
    expect(await turn("edit", false)).toContain("no");
    expect(existsSync(file("made.txt"))).toBe(false);
    expect(await turn("command", true)).toContain("once");
    expect(asked.map((q) => q.kind)).toEqual(["edit", "command"]);
  });

  it("stops an agent that edits without asking in ask mode", async () => {
    const { events } = recorder();
    const signal = new AbortController().signal;
    await expect(session.run("sneak", { mode: "ask" }, events, signal)).rejects.toThrow(
      "without asking",
    );
    await session.run("sneak", {}, events, signal);
  });

  it("restarts with its asking environment, and keeps the conversation", async () => {
    session.close();
    session = acpSession(process.execPath, [FAKE], "Fake", ctx(), {
      env: () => ({ FAKE_ASKS: "1" }),
    });
    const say = async (mode: "auto" | "ask") => {
      const { seen, events } = recorder();
      await session.run("about", { mode }, events, new AbortController().signal);
      return seen.text.join("");
    };
    expect(await say("auto")).toBe("small: s1 asks=no");
    expect(await say("ask")).toBe("small: s1 loaded asks=1");
    expect(await say("auto")).toBe("small: s1 loaded asks=no");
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
  const setup = (run: AgentSession["run"], saved?: SavedChoice, asks = true) => {
    const chat = new Map<string, AgentChatMessage>();
    const kept: SavedChoice[] = [];
    const opened: string[] = [];
    const agent = (id: string): HubAgent => ({
      id,
      label: id.toUpperCase(),
      asks,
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
      mode: "auto",
      choices: { a: { model: "m1", effort: "high" }, b: { model: "m1" } },
    });
    await expect(hub.select({ agent: "a", model: "--yolo" })).rejects.toThrow("valid model");
    await expect(hub.select({ agent: "zzz" })).rejects.toThrow("installed");
    await hub.select({ agent: "a", model: "" });
    hub.prompt({ prompt: "one" });
    await idle();
    expect(used).toEqual({ effort: "high", mode: "auto" });
    await hub.close();
  });

  const waiting = async (hub: ReturnType<typeof createAgentHub>, log: () => AgentChatMessage[]) => {
    while (!hub.status().waiting) await new Promise((r) => setTimeout(r, 5));
    return log().filter((m) => m.answer === "waiting");
  };

  it("asks about each change, and allowing all edits leaves commands to ask", async () => {
    const got: boolean[] = [];
    const { hub, idle, log, kept } = setup(async (prompt, choice, { ask }) => {
      expect(choice.mode).toBe("ask");
      expect(prompt).toContain("Ask mode");
      got.push(await ask({ kind: "edit", detail: file("a.txt"), diff: "+x" }));
      got.push(await ask({ kind: "edit", detail: "b" }));
      got.push(await ask({ kind: "command", detail: "rm -rf x" }));
    });
    await hub.setMode("ask");
    expect(kept.at(-1)).toMatchObject({ mode: "ask" });
    hub.prompt({ prompt: "one" });
    const [first] = await waiting(hub, log);
    expect(first).toMatchObject({ role: "ask", ask: "edit", text: "a.txt", diff: "+x" });
    hub.answer(first?.id ?? "", "all");
    const [command] = await waiting(hub, log);
    expect(command).toMatchObject({ ask: "command", text: "rm -rf x" });
    // Changing to auto says yes to edits only.
    await hub.setMode("auto");
    expect(hub.status()).toMatchObject({ waiting: true, mode: "auto" });
    hub.answer(command?.id ?? "", "no");
    await idle();
    expect(got).toEqual([true, true, false]);
    expect(() => hub.answer(command?.id ?? "", "yes")).toThrow("any more");
    await hub.close();
  });

  it("takes a message typed in place of an answer as a no, and runs it next", async () => {
    const ran: string[] = [];
    const { hub, idle, log } = setup(
      async (prompt, _choice, { ask }, signal) => {
        ran.push(prompt.split("\n")[0] ?? "");
        if (ran.length > 1) return;
        expect(await ask({ kind: "edit", detail: "a.txt" })).toBe(false);
        expect(signal.aborted).toBe(true);
      },
      { mode: "ask" },
    );
    hub.prompt({ prompt: "one" });
    hub.prompt({ prompt: "later" });
    await waiting(hub, log);
    hub.prompt({ prompt: "blue instead" });
    await idle();
    expect(ran).toEqual(["one", "blue instead", "later"]);
    expect(log().filter((m) => m.role === "note")).toEqual([]);
    expect(log().find((m) => m.role === "ask")?.answer).toBe("no");
    await hub.close();
  });

  it("doesn't start an agent that can't ask in ask mode", async () => {
    let ran = false;
    const { hub, idle, log } = setup(
      async () => {
        ran = true;
      },
      { mode: "ask" },
      false,
    );
    hub.prompt({ prompt: "one" });
    await idle();
    expect(ran).toBe(false);
    expect(log().at(-1)).toMatchObject({ status: "error" });
    await hub.close();
  });

  it("supports logging in and out dynamically when starting with no agents", async () => {
    let source: "none" | "saved" = "none";
    const builtin: HubAgent = {
      id: "diatomic",
      label: "Diatomic",
      open: () => ({
        options: async () => ({
          models: [{ id: "gpt-test", name: "gpt-test" }],
          efforts: [],
          customModel: true,
        }),
        run: async () => {},
        close: () => {},
      }),
    };
    const hub = createAgentHub({
      cwd: dir,
      agents: [],
      auth: {
        initialSource: "none",
        state: async () => ({
          source,
          ...(source === "saved" ? { provider: "openai", model: "gpt-test" } : {}),
          providers: [],
        }),
        login: async () => {
          source = "saved";
          return builtin;
        },
        logout: async () => {
          source = "none";
          return undefined;
        },
      },
      status: () => {},
      chat: () => {},
      activity: () => {},
    });
    expect(hub.status()).toMatchObject({
      connected: false,
      canConfigure: true,
      authSource: "none",
    });
    const loggedIn = await hub.login({ provider: "openai", apiKey: "test-key" });
    expect(loggedIn).toMatchObject({
      active: "diatomic",
      shown: "diatomic",
      auth: { source: "saved", provider: "openai" },
    });
    expect(hub.status()).toMatchObject({
      connected: true,
      agent: "diatomic",
      authSource: "saved",
    });
    const loggedOut = await hub.logout();
    expect(loggedOut).toMatchObject({ agents: [], auth: { source: "none" } });
    expect(hub.status()).toMatchObject({ connected: false, authSource: "none" });
    await hub.close();
  });
});
