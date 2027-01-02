import { describe, expect, it } from "vitest";
import { runAgentLoop } from "./agent-loop.js";
import { AnthropicProvider, toAnthropicMessages } from "./providers/anthropic.js";
import { toOpenAITools } from "./providers/openai-compatible.js";
import { findTools, withToolSearch } from "./tool-search.js";
import { createDefaultTools } from "./tools/index.js";
import type {
  AgentTool,
  ModelProvider,
  ModelRequest,
  ToolCall,
  ToolResultMessage,
} from "./types.js";

const tools = withToolSearch(createDefaultTools({ workspace: "/x/diatomic" }));
const user = { role: "user" as const, content: "go", timestamp: 0 };
const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** Runs the loop on scripted tool calls, one per turn. */
async function run(calls: [string, Record<string, unknown>][], agentTools: AgentTool[]) {
  const requests: ModelRequest[] = [];
  const provider: ModelProvider = {
    name: "fake",
    model: "fake",
    async stream(request) {
      const step = calls[requests.length];
      requests.push(request);
      const content: ToolCall[] = step
        ? [{ type: "toolCall", id: `c${requests.length}`, name: step[0], arguments: step[1] }]
        : [];
      return {
        role: "assistant",
        content,
        provider: "fake",
        model: "fake",
        stopReason: step ? "toolUse" : "stop",
        usage,
        timestamp: 0,
      };
    },
  };
  const added = await runAgentLoop(
    [user],
    [],
    { provider, systemPrompt: "", tools: agentTools },
    () => {},
  );
  const results = added.filter((m): m is ToolResultMessage => m.role === "toolResult");
  return { added, requests, results, texts: results.map((r) => r.content[0]?.text ?? "") };
}

const tool = (
  name: string,
  execute: (args: Record<string, unknown>) => string,
  readOnlyHint = true,
): AgentTool => ({
  name,
  label: name,
  description: name,
  annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false },
  parameters: { type: "object" },
  execute: async (_id, args) => ({ content: [{ type: "text", text: execute(args) }] }),
});

describe("loading tools on demand", () => {
  it("finds tools by name, else by words", () => {
    expect(findTools(tools, "component_save, theme_set").map((t) => t.name)).toEqual([
      "component_save",
      "theme_set",
    ]);
    expect(findTools(tools, "reply to comments")[0]?.name).toMatch(/^comment/);
  });

  it("names every tool it leaves out, and lists the rest", () => {
    const search = tools.find((t) => t.name === "tool_search");
    for (const t of tools.filter((t) => t.deferred)) expect(search?.description).toContain(t.name);
    expect(tools.find((t) => t.name === "edit")?.deferred).toBeUndefined();
    for (const name of [
      "component_data",
      "component_examples_save",
      "component_examples_generate",
      "component_focus",
    ]) {
      expect(tools.find((t) => t.name === name)?.deferred).toBeUndefined();
    }
  });

  it("gives other models the definition as text and runs it through tool_run", async () => {
    const listed = toOpenAITools(tools).map((t) => t.function.name);
    expect(listed).toContain("tool_run");
    expect(listed).not.toContain("component_save");
    const greet = { ...tool("greet", (a) => `hi ${a.who}`), deferred: true };
    const { texts, results } = await run(
      [
        ["tool_run", { name: "greet", arguments: { who: "Ada" } }],
        ["tool_run", { name: "greet", arguments: '{"who":"Bo"}' }],
        ["greet", { who: "Cy" }],
        ["tool_run", { name: "nope", arguments: {} }],
      ],
      [greet],
    );
    expect(texts).toEqual(["hi Ada", "hi Bo", "hi Cy", "Tool nope not found"]);
    expect(results[0]?.toolName).toBe("greet");
  });

  it("gives Claude references, and falls back to text where they aren't known", async () => {
    const { added } = await run([["tool_search", { query: "component_save" }]], tools);
    const block = (loads: boolean) => {
      const sent = toAnthropicMessages(added, loads).at(-1)?.content as { content: unknown[] }[];
      return sent[0]?.content;
    };
    expect(block(true)).toEqual([{ type: "tool_reference", tool_name: "component_save" }]);
    expect(block(false)).toEqual([
      { type: "text", text: expect.stringContaining('"name":"component_save"') },
    ]);
  });

  it("defers for Claude, keeps the list the same, and lists all if the API refuses", async () => {
    const bodies: { tools: Record<string, unknown>[] }[] = [];
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const client = new Anthropic({
      apiKey: "test",
      maxRetries: 0,
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        const message = bodies.length === 1 ? "tools.9.defer_loading: unknown field" : "no";
        return new Response(
          JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      },
    });
    const provider = new AnthropicProvider({ client });
    const request = { systemPrompt: "s", messages: [user], tools };
    expect((await provider.stream(request, () => {})).stopReason).toBe("error");
    const deferred = bodies.map((b) => b.tools.filter((t) => t.defer_loading).length);
    expect(deferred).toEqual([tools.filter((t) => t.deferred).length, 0]);
    expect(bodies[1]?.tools).toHaveLength(tools.length);
  });
});

describe("limits on going in circles", () => {
  const fails = tool("check", () => {
    throw new Error("broken");
  });

  it("refuses a call that failed twice, until something changes", async () => {
    const { texts } = await run(
      [
        ["check", { a: 1 }],
        ["check", { a: 1 }],
        ["check", { a: 1 }],
        ["check", { a: 2 }],
        ["fix", {}],
        ["check", { a: 1 }],
      ],
      [fails, tool("fix", () => "ok", false)],
    );
    expect(texts[1]).toBe("broken");
    expect(texts[2]).toMatch(/Not run: .*failed 2 times/);
    expect(texts[3]).toBe("broken");
    expect(texts[5]).toBe("broken");
  });

  it("stops a run where every call fails", async () => {
    const { added, requests } = await run(
      Array.from({ length: 20 }, (_, a) => ["check", { a }]),
      [fails],
    );
    expect(requests).toHaveLength(8);
    expect(added.at(-1)).toMatchObject({
      stopReason: "error",
      errorMessage: expect.stringMatching(/failed 8 times in a row/),
    });
  });

  it("doesn't send the same long result twice", async () => {
    let body = "a".repeat(500);
    const { texts } = await run(
      [
        ["look", {}],
        ["look", {}],
        ["set", { to: "b" }],
        ["look", {}],
        ["set", { to: "a" }],
        ["look", {}],
        ["look", {}],
      ],
      [
        tool("look", () => body),
        tool(
          "set",
          (a) => {
            body = String(a.to).repeat(500);
            return "ok";
          },
          false,
        ),
      ],
    );
    expect(texts.map((t) => t.slice(0, 9))).toEqual([
      "aaaaaaaaa",
      "Unchanged",
      "ok",
      "bbbbbbbbb",
      "ok",
      "aaaaaaaaa",
      "Unchanged",
    ]);
  });
});
