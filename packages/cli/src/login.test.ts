import { describe, expect, it } from "vitest";
import { fetchModels, pickModel } from "./login.js";

describe("fetchModels", () => {
  it("fetches Anthropic models with x-api-key and anthropic-version headers", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          data: [
            { id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" },
            { id: "claude-opus-4-5", display_name: "Claude Opus 4.5" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await fetchModels(
      "anthropic",
      "https://api.anthropic.com",
      "sk-ant-test",
      mockFetch,
    );
    expect(seenUrl).toBe("https://api.anthropic.com/v1/models");
    expect(seenHeaders["x-api-key"]).toBe("sk-ant-test");
    expect(seenHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(result).toEqual({
      models: [
        { id: "claude-opus-4-5", name: "Claude Opus 4.5" },
        { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      ],
    });
  });

  it("fetches Gemini models via OpenAI-compatible /models and strips models/ prefix", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          data: [
            { id: "models/gemini-2.5-flash", display_name: "Gemini 2.5 Flash" },
            { id: "models/gemini-2.5-pro", display_name: "Gemini 2.5 Pro" },
            { id: "gemini-2.5-pro" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await fetchModels(
      "gemini",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "AIza-test-key",
      mockFetch,
    );
    expect(seenUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai/models");
    expect(seenHeaders.Authorization).toBe("Bearer AIza-test-key");
    expect(result).toEqual({
      models: [
        { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
        { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
      ],
    });
  });

  it("omits Authorization header for custom endpoints without an API key", async () => {
    let seenHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (_input, init) => {
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(JSON.stringify({ data: [{ id: "llama3.2" }] }), { status: 200 });
    };

    const result = await fetchModels("custom", "http://localhost:11434/v1/", undefined, mockFetch);
    expect(seenHeaders.Authorization).toBeUndefined();
    expect(result).toEqual({ models: [{ id: "llama3.2" }] });
  });

  it("returns an error message without throwing on HTTP or network failure", async () => {
    const unauthorized: typeof fetch = async () =>
      new Response("Unauthorized", { status: 401, statusText: "Unauthorized" });
    expect(
      await fetchModels("openai", "https://api.openai.com/v1", "bad-key", unauthorized),
    ).toEqual({
      models: [],
      error: "HTTP 401 Unauthorized",
    });

    const networkFail: typeof fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(
      await fetchModels("custom", "http://localhost:11434/v1", undefined, networkFail),
    ).toEqual({
      models: [],
      error: "ECONNREFUSED",
    });
  });
});

describe("pickModel", () => {
  it("lists models and selects by number, re-prompting on out-of-range numbers", async () => {
    const answers = ["9", "2"];
    const output: string[] = [];
    const chosen = await pickModel(
      [
        { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
        { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
      ],
      "gemini-2.5-pro",
      async () => answers.shift() ?? "",
      undefined,
      (text) => output.push(text),
    );
    expect(chosen).toBe("gemini-2.5-pro");
    const printed = output.join("");
    expect(printed).toContain("Available models (2):");
    expect(printed).toContain("1. gemini-2.5-flash");
    expect(printed).toContain("2. gemini-2.5-pro");
    expect(printed).toContain("default");
    expect(printed).toContain("Pick a number between 1 and 2");
  });

  it("uses defaultModel on empty input and allows entering a custom model ID", async () => {
    const models = [{ id: "gpt-4.1" }, { id: "gpt-4.1-mini" }];
    expect(
      await pickModel(
        models,
        "gpt-4.1",
        async () => "",
        undefined,
        () => {},
      ),
    ).toBe("gpt-4.1");
    expect(
      await pickModel(
        models,
        "gpt-4.1",
        async () => "o3-mini",
        undefined,
        () => {},
      ),
    ).toBe("o3-mini");
  });

  it("falls back to manual entry when no models could be fetched", async () => {
    const output: string[] = [];
    const chosen = await pickModel(
      [],
      "gemini-2.5-pro",
      async () => "",
      "HTTP 401 Unauthorized",
      (text) => output.push(text),
    );
    expect(chosen).toBe("gemini-2.5-pro");
    expect(output.join("")).toContain("Could not fetch models (HTTP 401 Unauthorized)");
  });
});
