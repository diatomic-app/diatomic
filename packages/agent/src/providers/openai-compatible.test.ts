import { describe, expect, it } from "vitest";
import type { AgentTool, AssistantStreamEvent, Message } from "../types.js";
import { OpenAICompatibleProvider, toOpenAIMessages } from "./openai-compatible.js";

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("toOpenAIMessages", () => {
  it("converts system, user, assistant tool calls, and tool results", () => {
    const messages: Message[] = [
      { role: "user", content: "Check contrast", timestamp: 1 },
      {
        role: "assistant",
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
        stopReason: "toolUse",
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
        content: [
          { type: "thinking", thinking: "ignored in history" },
          { type: "text", text: "Checking now." },
          {
            type: "toolCall",
            id: "call_1",
            name: "component_check",
            arguments: { name: "Button" },
          },
        ],
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "component_check",
        isError: false,
        content: [{ type: "text", text: "All checks pass" }],
        timestamp: 3,
      },
    ];

    expect(toOpenAIMessages("Be helpful.", messages)).toEqual([
      { role: "system", content: "Be helpful." },
      { role: "user", content: "Check contrast" },
      {
        role: "assistant",
        content: "Checking now.",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "component_check", arguments: '{"name":"Button"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "All checks pass" },
    ]);
  });
});

describe("OpenAICompatibleProvider", () => {
  it("streams text, reasoning, tool calls, usage, and sends OpenRouter headers", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return sseResponse([
        'data: {"choices":[{"delta":{"reasoning":"Thinking... "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n',
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc_1","function":{"name":"read","arguments":"{\\"path\\":"}}]}}]}\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]},"finish_reason":"tool_calls"}]}\n',
        'data: {"usage":{"prompt_tokens":42,"completion_tokens":18,"prompt_tokens_details":{"cached_tokens":10,"cache_write_tokens":5}}}\n',
        "data: [DONE]\n\n",
      ]);
    };

    const tool: AgentTool = {
      name: "read",
      label: "Read",
      description: "Read a file",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      execute: async () => ({ content: [{ type: "text", text: "" }] }),
    };

    const provider = new OpenAICompatibleProvider({
      name: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1/",
      model: "anthropic/claude-sonnet-4.5",
      apiKey: "sk-or-v1-test-key",
      fetch: mockFetch,
    });

    const events: AssistantStreamEvent[] = [];
    const msg = await provider.stream(
      {
        systemPrompt: "sys",
        messages: [{ role: "user", content: "hi", timestamp: 1 }],
        tools: [tool],
      },
      (e) => events.push(e),
    );

    expect(seenUrl).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(seenHeaders.authorization).toBe("Bearer sk-or-v1-test-key");
    expect(seenHeaders["HTTP-Referer"]).toBe("https://diatomic.app");
    expect(seenHeaders["X-Title"]).toBe("Diatomic");
    expect(seenBody.model).toBe("anthropic/claude-sonnet-4.5");
    expect(seenBody.stream).toBe(true);
    // Claude caches only when asked.
    expect(seenBody.cache_control).toEqual({ type: "ephemeral" });

    expect(events).toEqual([
      { type: "thinking_delta", delta: "Thinking... " },
      { type: "text_delta", delta: "Hel" },
      { type: "text_delta", delta: "lo" },
      { type: "toolcall_start", id: "tc_1", name: "read" },
    ]);
    expect(msg).toMatchObject({
      role: "assistant",
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4.5",
      stopReason: "toolUse",
      usage: { inputTokens: 27, outputTokens: 18, cacheReadTokens: 10, cacheWriteTokens: 5 },
      content: [
        { type: "thinking", thinking: "Thinking... " },
        { type: "text", text: "Hello" },
        { type: "toolCall", id: "tc_1", name: "read", arguments: { path: "a.ts" } },
      ],
    });
  });

  it("returns an error assistant message instead of throwing on HTTP failure", async () => {
    const provider = new OpenAICompatibleProvider({
      name: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1",
      apiKey: "sk-bad",
      fetch: async () =>
        new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    });

    const msg = await provider.stream(
      { systemPrompt: "", messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: [] },
      () => {},
    );
    expect(msg.stopReason).toBe("error");
    expect(msg.errorMessage).toContain("401");
    expect(msg.errorMessage).toContain("Incorrect API key");
  });

  it("unwraps JSON-array HTTP error bodies", async () => {
    const provider = new OpenAICompatibleProvider({
      name: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-pro",
      apiKey: "test-bad-key",
      fetch: async () =>
        new Response(
          JSON.stringify([{ error: { code: 400, message: "Please pass a valid API key" } }]),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        ),
    });

    const msg = await provider.stream(
      { systemPrompt: "", messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: [] },
      () => {},
    );
    expect(msg.stopReason).toBe("error");
    expect(msg.errorMessage).toContain("400");
    expect(msg.errorMessage).toContain("Please pass a valid API key");
  });

  it("handles non-streaming JSON responses", async () => {
    const provider = new OpenAICompatibleProvider({
      name: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-pro",
      apiKey: "AIza-test",
      fetch: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Done." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    const deltas: string[] = [];
    const msg = await provider.stream(
      { systemPrompt: "", messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: [] },
      (e) => {
        if (e.type === "text_delta") deltas.push(e.delta);
      },
    );
    expect(deltas).toEqual(["Done."]);
    expect(msg.stopReason).toBe("stop");
    expect(msg.content).toEqual([{ type: "text", text: "Done." }]);
    expect(msg.usage.inputTokens).toBe(5);
  });

  it("preserves and replays Gemini thought_signature extra_content on tool calls", async () => {
    const provider = new OpenAICompatibleProvider({
      name: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-3.8-flash",
      apiKey: "test-gem-key",
      fetch: async () =>
        sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_g1","function":{"name":"component_data","arguments":"{\\"file\\":\\"Tx.svelte\\"}"},"extra_content":{"google":{"thought_signature":"sig_abc123"}}}]}}]}\n',
          'data: {"choices":[{"finish_reason":"tool_calls"}]}\n',
          "data: [DONE]\n\n",
        ]),
    });

    const msg = await provider.stream(
      { systemPrompt: "", messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: [] },
      () => {},
    );
    expect(msg.content).toEqual([
      {
        type: "toolCall",
        id: "call_g1",
        name: "component_data",
        arguments: { file: "Tx.svelte" },
        extraContent: { google: { thought_signature: "sig_abc123" } },
      },
    ]);

    const replayed = toOpenAIMessages("", [
      { role: "user", content: "hi", timestamp: 1 },
      msg,
      {
        role: "toolResult",
        toolCallId: "call_g1",
        toolName: "component_data",
        isError: false,
        content: [{ type: "text", text: "ok" }],
        timestamp: 2,
      },
    ]);
    expect(replayed[1]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_g1",
          type: "function",
          function: { name: "component_data", arguments: '{"file":"Tx.svelte"}' },
          extra_content: { google: { thought_signature: "sig_abc123" } },
        },
      ],
    });
  });
});
