import { describe, expect, it } from "vitest";
import { createApprover, parseAnswer } from "./approval.js";
import { parseArgs } from "./args.js";
import { Renderer } from "./render.js";

describe("parseArgs", () => {
  it("parses flags and a bare prompt", () => {
    const o = parseArgs(
      ["--yolo", "-m", "claude-sonnet-5-5", "-e", "xhigh", "fix", "the", "bug"],
      {},
    );
    expect(o).toMatchObject({
      yolo: true,
      model: "claude-sonnet-5-5",
      effort: "xhigh",
      prompt: "fix the bug",
    });
  });

  it("uses DIATOMIC_MODEL and defaults", () => {
    expect(parseArgs([], { DIATOMIC_MODEL: "claude-haiku-5-5" })).toMatchObject({
      model: "claude-haiku-5-5",
      effort: "high",
      yolo: false,
    });
    expect(parseArgs([], {}).model).toBe("claude-opus-5-5");
  });

  it("parses the mcp command", () => {
    expect(parseArgs(["mcp", "--with-file-tools"], {})).toMatchObject({
      command: "mcp",
      withFileTools: true,
    });
    expect(parseArgs(["mcp"], {})).toMatchObject({ command: "mcp", withFileTools: false });
    expect(() => parseArgs(["mcp", "hello"], {})).toThrow(/no prompt/);
    expect(parseArgs(["explain", "mcp"], {})).toMatchObject({
      command: "chat",
      prompt: "explain mcp",
    });
  });

  it("parses login, logout and mcp --http", () => {
    expect(parseArgs(["login"], {}).command).toBe("login");
    expect(parseArgs(["logout"], {}).command).toBe("logout");
    expect(parseArgs(["status"], {}).command).toBe("status");
    expect(parseArgs(["doctor", "--fix"], {})).toMatchObject({ command: "doctor", fix: true });
    expect(parseArgs(["mcp", "--http", "--port", "8080", "--host", "0.0.0.0"], {})).toMatchObject({
      command: "mcp",
      http: true,
      port: 8080,
      host: "0.0.0.0",
    });
    expect(parseArgs(["mcp"], { PORT: "9000" }).port).toBe(9000);
    expect(() => parseArgs(["mcp", "--http", "--with-file-tools"], {})).toThrow(
      /only works over stdio/,
    );
  });

  it("keeps the short help short, with everything in --help-all", async () => {
    const { HELP, HELP_ALL } = await import("./args.js");
    expect(HELP.split("\n").length).toBeLessThanOrEqual(15);
    expect(HELP_ALL).toContain("--with-file-tools");
    expect(HELP_ALL).toContain("--build");
    expect(parseArgs(["preview", "--build"], {})).toMatchObject({
      command: "preview",
      build: true,
    });
    expect(parseArgs(["setup", "claude", "--build"], {})).toMatchObject({
      command: "setup",
      agent: "claude",
      build: true,
    });
    expect(parseArgs(["mcp", "--build"], {})).toMatchObject({ command: "mcp", build: true });
    expect(parseArgs(["mocks", "--overwrite", "--dry-run", "Modal"], {})).toMatchObject({
      command: "mocks",
      overwrite: true,
      dryRun: true,
      mockTarget: "Modal",
    });
    expect(parseArgs(["--help-all"], {})).toMatchObject({ help: true, helpAll: true });
  });

  it("rejects bad input", () => {
    expect(() => parseArgs(["--effort", "huge"], {})).toThrow(/--effort/);
    expect(() => parseArgs(["--nope"], {})).toThrow(/Unknown option/);
    expect(() => parseArgs(["-p"], {})).toThrow(/needs a value/);
  });
});

describe("approval", () => {
  const ctx = (name: string) => ({
    tool: { name } as never,
    toolCall: { type: "toolCall" as const, id: "1", name, arguments: {} },
    args: {},
  });

  it("parses answers", () => {
    expect(parseAnswer("")).toBe("yes");
    expect(parseAnswer("A")).toBe("always");
    expect(parseAnswer("nah")).toBe("no");
  });

  it("asks for mutating tools only, and remembers always", async () => {
    const asked: string[] = [];
    const answers = ["a", "n"];
    const approve = createApprover({
      yolo: false,
      describe: (c) => c.tool.name,
      ask: async (q) => {
        asked.push(q);
        return answers.shift() ?? "y";
      },
    });
    expect(await approve(ctx("read"))).toBeUndefined();
    expect(await approve(ctx("bash"))).toBeUndefined();
    expect(await approve(ctx("bash"))).toBeUndefined();
    expect(await approve(ctx("write"))).toMatchObject({ block: true });
    expect(asked).toHaveLength(2);
  });

  it("blocks mutating tools when it cannot ask, unless yolo", async () => {
    expect(await createApprover({ yolo: false, describe: () => "" })(ctx("edit"))).toMatchObject({
      block: true,
    });
    expect(await createApprover({ yolo: true, describe: () => "" })(ctx("edit"))).toBeUndefined();
  });
});

describe("Renderer", () => {
  it("prints streamed text, tool calls and errors", () => {
    let out = "";
    const r = new Renderer({ write: (s) => (out += s) });
    const message = {
      role: "assistant" as const,
      content: [],
      provider: "p",
      model: "m",
      stopReason: "stop" as const,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      timestamp: 0,
    };
    r.handle({ type: "message_update", message, event: { type: "text_delta", delta: "Hello" } });
    r.handle({
      type: "tool_execution_start",
      toolCallId: "1",
      toolName: "bash",
      args: { command: "ls" },
    });
    r.handle({
      type: "tool_execution_end",
      toolCallId: "1",
      toolName: "bash",
      isError: false,
      result: { content: [{ type: "text", text: "a.txt" }] },
    });
    r.handle({
      type: "message_end",
      message: { ...message, stopReason: "error", errorMessage: "nope" },
    });
    expect(out).toContain("Hello\n");
    expect(out).toContain("bash ls");
    expect(out).toContain("a.txt");
    expect(out).toContain("Error: nope");
  });

  it("shows a TTY working spinner and clears it when output streams", () => {
    let out = "";
    const r = new Renderer({ write: (s) => (out += s), isTTY: true });
    const message = {
      role: "assistant" as const,
      content: [],
      provider: "p",
      model: "m",
      stopReason: "stop" as const,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      timestamp: 0,
    };
    r.handle({ type: "agent_start" });
    expect(out).toContain("Thinking");
    r.handle({ type: "message_update", message, event: { type: "text_delta", delta: "Hi" } });
    expect(out).toContain("\r\x1b[2K");
    expect(out).toContain("Hi");
    r.handle({ type: "agent_end", messages: [] });
    r.stopSpinner();
  });
});

describe("config", () => {
  it("saves a key readable only by the user, finds it, and clears it", async () => {
    const { mkdtemp, stat } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { saveConfig, loadConfig, clearApiKey, credentialSource } = await import("./config.js");
    const dir = await mkdtemp(join(tmpdir(), "diatomic-config-"));
    const path = join(dir, "diatomic", "config.json");
    await saveConfig({ anthropicApiKey: "sk-ant-test-0123456789abcdefghij" }, path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const config = await loadConfig(path);
    expect(credentialSource(config, { XDG_CONFIG_HOME: dir })).toBe("saved");
    expect(credentialSource(config, { ANTHROPIC_API_KEY: "x" })).toBe("env");
    expect(credentialSource({}, { XDG_CONFIG_HOME: dir })).toBe("none");
    expect(await clearApiKey(path)).toBe(true);
    expect(await loadConfig(path)).toEqual({});
  });

  it("validates API keys without brittle prefix lock-in", async () => {
    const { looksLikeApiKey } = await import("./config.js");
    expect(looksLikeApiKey(`sk-ant-${"a".repeat(24)}`)).toBe(true);
    expect(looksLikeApiKey(`sk-or-v1-${"a".repeat(24)}`, "openrouter")).toBe(true);
    expect(looksLikeApiKey(`sk-proj-${"a".repeat(24)}`, "openai")).toBe(true);
    expect(looksLikeApiKey(`AIza${"a".repeat(24)}`, "gemini")).toBe(true);
    expect(looksLikeApiKey(`AQ.Ab${"a".repeat(24)}`, "gemini")).toBe(true);
    expect(looksLikeApiKey(`any-future-format-${"a".repeat(12)}`, "openrouter")).toBe(true);
    // Rejects too-short strings, whitespace, and header-injection control characters.
    expect(looksLikeApiKey("hello")).toBe(false);
    expect(looksLikeApiKey("key with spaces here", "gemini")).toBe(false);
    expect(looksLikeApiKey(`validkey12345\r\nX-Injected: 1`, "openai")).toBe(false);
    expect(looksLikeApiKey(`validkey12345\nnextline`, "anthropic")).toBe(false);
    expect(looksLikeApiKey(`validkey12345\x00null`, "gemini")).toBe(false);
    expect(looksLikeApiKey("any-token", "custom")).toBe(true);
    expect(looksLikeApiKey("   ", "custom")).toBe(false);
    expect(looksLikeApiKey("bad\r\nheader", "custom")).toBe(false);
  });

  it("persists, deduplicates, and reloads chat history with 0600 permissions", async () => {
    const { mkdtemp, stat } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { appendHistory, loadHistory } = await import("./history.js");
    const dir = await mkdtemp(join(tmpdir(), "diatomic-hist-"));
    const path = join(dir, "diatomic", "history");

    expect(await loadHistory(path)).toEqual([]);
    await appendHistory("first prompt", path);
    await appendHistory("first prompt", path); // consecutive repeat ignored
    await appendHistory("line one\nline two", path);
    await appendHistory("first prompt", path); // non-consecutive repeat kept

    expect((await stat(path)).mode & 0o777).toBe(0o600);
    // Most-recent-first for Node readline.
    expect(await loadHistory(path)).toEqual(["first prompt", "line one\nline two", "first prompt"]);
  });

  it("resolves multi-provider credentials from env, saved config, and overrides", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { saveConfig, loadConfig, clearApiKey, resolveAuth } = await import("./config.js");
    const dir = await mkdtemp(join(tmpdir(), "diatomic-multi-"));
    const path = join(dir, "diatomic", "config.json");

    // Auto-detects OpenRouter / OpenAI / Gemini from env when nothing is saved.
    expect(
      resolveAuth({}, {}, { XDG_CONFIG_HOME: dir, OPENROUTER_API_KEY: "test-or-key" }),
    ).toMatchObject({
      provider: "openrouter",
      source: "env",
      apiKey: "test-or-key",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "anthropic/claude-sonnet-4.5",
    });
    expect(
      resolveAuth({}, {}, { XDG_CONFIG_HOME: dir, GEMINI_API_KEY: "test-gem-key" }),
    ).toMatchObject({
      provider: "gemini",
      source: "env",
      apiKey: "test-gem-key",
      model: "gemini-2.5-pro",
    });

    // Saved provider + model + key, plus per-provider logout.
    const savedOr = "test-saved-openrouter";
    const savedOai = "test-saved-openai";
    await saveConfig(
      {
        provider: "openrouter",
        model: "openai/gpt-4.1",
        apiKeys: {
          openrouter: savedOr,
          openai: savedOai,
        },
      },
      path,
    );
    const saved = await loadConfig(path);
    expect(resolveAuth(saved, {}, { XDG_CONFIG_HOME: dir })).toMatchObject({
      provider: "openrouter",
      source: "saved",
      apiKey: savedOr,
      model: "openai/gpt-4.1",
    });
    expect(resolveAuth(saved, { provider: "openai" }, { XDG_CONFIG_HOME: dir })).toMatchObject({
      provider: "openai",
      source: "saved",
      apiKey: savedOai,
      model: "gpt-4.1",
    });

    // Clearing only openrouter keeps openai saved.
    expect(await clearApiKey(path, "openrouter")).toBe(true);
    const afterPartial = await loadConfig(path);
    expect(afterPartial.apiKeys).toEqual({ openai: savedOai });
    expect(await clearApiKey(path)).toBe(true);
    expect(await loadConfig(path)).toEqual({});
  });

  it("parses --provider, --base-url, and login/logout provider arguments", () => {
    expect(parseArgs(["login", "openrouter"], {})).toMatchObject({
      command: "login",
      provider: "openrouter",
    });
    expect(parseArgs(["logout", "claude"], {})).toMatchObject({
      command: "logout",
      provider: "anthropic",
    });
    expect(
      parseArgs(["--provider", "gemini", "-m", "gemini-2.5-flash", "hello"], {}),
    ).toMatchObject({
      command: "chat",
      provider: "gemini",
      model: "gemini-2.5-flash",
      modelExplicit: true,
      prompt: "hello",
    });
    expect(
      parseArgs(["--provider", "custom", "--base-url", "http://localhost:11434/v1"], {}),
    ).toMatchObject({
      provider: "custom",
      baseUrl: "http://localhost:11434/v1",
    });
    expect(() => parseArgs(["--provider", "nope"], {})).toThrow(/--provider/);
  });
});

describe("parseArgs preview", () => {
  it("takes one component or page to show first", () => {
    expect(parseArgs(["preview", "src/button.tsx"], {}).focus).toBe("src/button.tsx");
    expect(() => parseArgs(["preview", "a", "b"], {})).toThrow(/takes no prompt/);
  });
  it("parses the preview command and flags", () => {
    expect(parseArgs(["preview"], {})).toMatchObject({
      command: "preview",
      preview: true,
      open: true,
      previewPort: 4800,
    });
    expect(parseArgs(["--no-preview", "--no-open", "--preview-port", "5000"], {})).toMatchObject({
      command: "chat",
      preview: false,
      open: false,
      previewPort: 5000,
    });
  });
});

describe("parseArgs import", () => {
  it("parses the import command", () => {
    expect(parseArgs(["import"], {})).toMatchObject({ command: "import" });
    expect(() => parseArgs(["import", "stuff"], {})).toThrow(/no prompt/);
  });
});
