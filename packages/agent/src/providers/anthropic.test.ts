import { describe, expect, it } from "vitest";
import type { Message } from "../types.js";
import { AnthropicProvider, toAnthropicMessages, toAssistantMessage } from "./anthropic.js";

const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe("toAnthropicMessages", () => {
  it("replays provider blocks unchanged and groups tool results in one user turn", () => {
    const thinking = { type: "thinking", thinking: "", signature: "sig" };
    const messages: Message[] = [
      { role: "user", content: "hi", timestamp: 0 },
      {
        role: "assistant",
        provider: "anthropic",
        model: "m",
        stopReason: "toolUse",
        usage,
        timestamp: 0,
        content: [],
        providerContent: [
          thinking,
          { type: "tool_use", id: "a", name: "read", input: { path: "x" } },
          { type: "tool_use", id: "b", name: "read", input: { path: "y" } },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "a",
        toolName: "read",
        content: [{ type: "text", text: "A" }],
        isError: false,
        timestamp: 0,
      },
      {
        role: "toolResult",
        toolCallId: "b",
        toolName: "read",
        content: [],
        isError: true,
        timestamp: 0,
      },
      { role: "user", content: "and?", timestamp: 0 },
    ];
    const out = toAnthropicMessages(messages);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect((out[1]?.content as unknown[] | undefined)?.[0]).toBe(thinking);
    expect(out[2]?.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "a",
        content: [{ type: "text", text: "A" }],
        is_error: false,
      },
      {
        type: "tool_result",
        tool_use_id: "b",
        content: [{ type: "text", text: "(no output)" }],
        is_error: true,
      },
      { type: "text", text: "and?" },
    ]);
  });

  it("drops failed assistant turns", () => {
    const out = toAnthropicMessages([
      { role: "user", content: "a", timestamp: 0 },
      {
        role: "assistant",
        provider: "anthropic",
        model: "m",
        stopReason: "error",
        usage,
        timestamp: 0,
        content: [],
      },
      { role: "user", content: "b", timestamp: 0 },
    ]);
    expect(out).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      },
    ]);
  });
});

describe("toAssistantMessage", () => {
  it("maps content, stop reason and usage", () => {
    const message = toAssistantMessage(
      {
        id: "msg",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        stop_reason: "tool_use",
        content: [
          { type: "thinking", thinking: "hmm", signature: "s" },
          { type: "text", text: "Reading", citations: null },
          { type: "tool_use", id: "t", name: "read", input: { path: "a" } },
        ],
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 2,
        },
      } as never,
      "anthropic",
    );
    expect(message.stopReason).toBe("toolUse");
    expect(message.content).toEqual([
      { type: "thinking", thinking: "hmm" },
      { type: "text", text: "Reading" },
      { type: "toolCall", id: "t", name: "read", arguments: { path: "a" } },
    ]);
    expect(message.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
    });
  });
});

describe("AnthropicProvider", () => {
  it("defaults to Claude Opus 5.5", () => {
    expect(new AnthropicProvider({ apiKey: "sk-test" }).model).toBe("claude-opus-5-5");
  });

  it("caches the tools and system prompt on their own, and the conversation as it grows", async () => {
    let body: Record<string, unknown> = {};
    const provider = new AnthropicProvider({
      client: new (await import("@anthropic-ai/sdk")).default({
        apiKey: "sk-test",
        maxRetries: 0,
        fetch: async (_url, init) => {
          body = JSON.parse(String(init?.body));
          return new Response("{}", { status: 400 });
        },
      }),
    });
    await provider.stream(
      { systemPrompt: "sys", messages: [{ role: "user", content: "hi", timestamp: 0 }], tools: [] },
      () => {},
    );
    const cache_control = { type: "ephemeral" };
    expect(body.system).toEqual([{ type: "text", text: "sys", cache_control }]);
    expect(body.cache_control).toEqual(cache_control);
  });

  it("returns a failed request as an error message instead of throwing", async () => {
    // Point the request at a closed port so no network call leaves the machine.
    const offline = new AnthropicProvider({
      client: new (await import("@anthropic-ai/sdk")).default({
        apiKey: "sk-test",
        baseURL: "http://127.0.0.1:9",
        maxRetries: 0,
      }),
    });
    const message = await offline.stream(
      { systemPrompt: "", messages: [{ role: "user", content: "hi", timestamp: 0 }], tools: [] },
      () => {},
    );
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).toBeTruthy();
  });
});
