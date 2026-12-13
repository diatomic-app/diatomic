import { describe, expect, it } from "vitest";
import { Agent } from "./agent.js";
import { runAgentLoop } from "./agent-loop.js";
import type {
  AgentEvent,
  AgentTool,
  AssistantMessage,
  AssistantStreamEvent,
  ModelProvider,
  ModelRequest,
  ToolCall,
} from "./types.js";

type Step = Partial<AssistantMessage> & { text?: string; calls?: ToolCall[] };

/** A provider that replays scripted turns and records what it was sent. */
function scripted(steps: Step[]): ModelProvider & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    name: "fake",
    model: "fake-1",
    requests,
    async stream(request, onEvent: (e: AssistantStreamEvent) => void) {
      requests.push({ ...request, messages: [...request.messages] });
      const step = steps.shift();
      if (!step) throw new Error("no scripted step left");
      if (step.text) onEvent({ type: "text_delta", delta: step.text });
      for (const call of step.calls ?? [])
        onEvent({ type: "toolcall_start", id: call.id, name: call.name });
      return {
        role: "assistant",
        content: [
          ...(step.text ? [{ type: "text" as const, text: step.text }] : []),
          ...(step.calls ?? []),
        ],
        provider: "fake",
        model: "fake-1",
        stopReason: step.stopReason ?? (step.calls?.length ? "toolUse" : "stop"),
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        timestamp: 0,
        ...(step.errorMessage ? { errorMessage: step.errorMessage } : {}),
      };
    },
  };
}

const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

function echoTool(log: string[] = [], delayMs = 0): AgentTool {
  return {
    name: "echo",
    label: "Echo",
    description: "Echo text back",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(_id, args) {
      const text = String(args.text);
      if (delayMs) await new Promise((r) => setTimeout(r, text === "slow" ? delayMs : 0));
      log.push(text);
      return { content: [{ type: "text", text: `echo: ${text}` }] };
    },
  };
}

const user = (text: string) => ({ role: "user" as const, content: text, timestamp: 0 });

describe("runAgentLoop", () => {
  it("runs tools and feeds results back until the model stops", async () => {
    const provider = scripted([{ calls: [call("1", "echo", { text: "hi" })] }, { text: "done" }]);
    const events: AgentEvent["type"][] = [];
    const added = await runAgentLoop(
      [user("go")],
      [],
      { provider, systemPrompt: "sys", tools: [echoTool()] },
      (e) => {
        events.push(e.type);
      },
    );

    expect(added.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    const result = added[2];
    expect(result?.role === "toolResult" && result.content[0]?.text).toBe("echo: hi");
    expect(provider.requests[1]?.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
    ]);
    expect(events[0]).toBe("agent_start");
    expect(events.at(-1)).toBe("agent_end");
    expect(events).toContain("tool_execution_start");
    expect(events.filter((e) => e === "turn_end")).toHaveLength(2);
  });

  it("returns invalid arguments and unknown tools to the model as errors", async () => {
    const provider = scripted([
      { calls: [call("1", "echo", { text: 5 }), call("2", "nope", {})] },
      { text: "ok" },
    ]);
    const added = await runAgentLoop(
      [user("go")],
      [],
      { provider, systemPrompt: "", tools: [echoTool()] },
      () => {},
    );
    const results = added.filter((m) => m.role === "toolResult");
    expect(results.map((r) => r.isError)).toEqual([true, true]);
    expect(results[0]?.content[0]?.text).toContain("text must be a string");
    expect(results[1]?.content[0]?.text).toContain("Tool nope not found");
  });

  it("keeps results in call order when tools run in parallel", async () => {
    const provider = scripted([
      { calls: [call("1", "echo", { text: "slow" }), call("2", "echo", { text: "fast" })] },
      { text: "ok" },
    ]);
    const log: string[] = [];
    const added = await runAgentLoop(
      [user("go")],
      [],
      { provider, systemPrompt: "", tools: [echoTool(log, 30)] },
      () => {},
    );
    expect(log).toEqual(["fast", "slow"]);
    const ids = added.filter((m) => m.role === "toolResult").map((m) => m.toolCallId);
    expect(ids).toEqual(["1", "2"]);
  });

  it("fails every tool call from a message cut off by the token limit", async () => {
    const log: string[] = [];
    const provider = scripted([
      { calls: [call("1", "echo", { text: "x" })], stopReason: "length" },
      { text: "retrying" },
    ]);
    const added = await runAgentLoop(
      [user("go")],
      [],
      { provider, systemPrompt: "", tools: [echoTool(log)] },
      () => {},
    );
    expect(log).toEqual([]);
    const result = added.find((m) => m.role === "toolResult");
    expect(result?.isError).toBe(true);
  });

  it("lets beforeToolCall block a call", async () => {
    const log: string[] = [];
    const provider = scripted([{ calls: [call("1", "echo", { text: "x" })] }, { text: "ok" }]);
    const added = await runAgentLoop(
      [user("go")],
      [],
      {
        provider,
        systemPrompt: "",
        tools: [echoTool(log)],
        beforeToolCall: () => ({ block: true, reason: "no thanks" }),
      },
      () => {},
    );
    expect(log).toEqual([]);
    const result = added.find((m) => m.role === "toolResult");
    expect(result?.content[0]?.text).toBe("no thanks");
  });

  it("stops on a provider error", async () => {
    const provider = scripted([{ stopReason: "error", errorMessage: "boom" }]);
    const added = await runAgentLoop(
      [user("go")],
      [],
      { provider, systemPrompt: "", tools: [] },
      () => {},
    );
    expect(added.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: "boom",
    });
  });

  it("stops after maxTurns", async () => {
    const provider = scripted([
      { calls: [call("1", "echo", { text: "a" })] },
      { calls: [call("2", "echo", { text: "b" })] },
    ]);
    const added = await runAgentLoop(
      [user("go")],
      [],
      { provider, systemPrompt: "", tools: [echoTool()], maxTurns: 1 },
      () => {},
    );
    expect(provider.requests).toHaveLength(1);
    expect(added.at(-1)).toMatchObject({ stopReason: "error" });
  });

  it("sends steering messages before the next model call, and handles follow-ups", async () => {
    const provider = scripted([
      { calls: [call("1", "echo", { text: "a" })] },
      { text: "one" },
      { text: "two" },
    ]);
    const steering = [user("also do b")];
    const followUps = [user("then c")];
    await runAgentLoop(
      [user("go")],
      [],
      {
        provider,
        systemPrompt: "",
        tools: [echoTool()],
        getSteeringMessages: () => steering.splice(0),
        getFollowUpMessages: () => followUps.splice(0),
      },
      () => {},
    );
    expect(provider.requests).toHaveLength(3);
    // "also do b" was picked up at startup, so it reaches the first model call.
    expect(provider.requests[0]?.messages.map((m) => m.role === "user" && m.content)).toEqual([
      "go",
      "also do b",
    ]);
    expect(provider.requests[2]?.messages.at(-1)).toMatchObject({ content: "then c" });
  });
});

describe("Agent", () => {
  it("keeps the transcript across prompts", async () => {
    const provider = scripted([{ text: "first" }, { text: "second" }]);
    const agent = new Agent({ provider, systemPrompt: "", tools: [] });
    const updates: string[] = [];
    agent.subscribe((e) => {
      if (e.type === "message_update" && e.event.type === "text_delta") updates.push(e.event.delta);
    });
    const a = await agent.prompt("one");
    const b = await agent.prompt("two");
    expect(a?.content[0]).toEqual({ type: "text", text: "first" });
    expect(b?.content[0]).toEqual({ type: "text", text: "second" });
    expect(agent.messages).toHaveLength(4);
    expect(updates).toEqual(["first", "second"]);
    agent.reset();
    expect(agent.messages).toHaveLength(0);
  });
});
