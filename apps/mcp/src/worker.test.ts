import { describe, expect, it } from "vitest";
import worker, * as entry from "./worker.js";

const env = {};
const post = (body: unknown, headers: Record<string, string> = {}) =>
  worker.fetch(
    new Request("https://mcp.diatomic.app/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    env,
  );

describe("hosted MCP worker", () => {
  it("exports only the handler, or Workers refuses to start it", () => {
    expect(Object.keys(entry)).toEqual(["default"]);
  });

  it("lists only the stateless design tools, all read-only", async () => {
    const res = await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    expect(res.status).toBe(200);
    const { result } = (await res.json()) as {
      result: { tools: Array<{ name: string; annotations: Record<string, unknown> }> };
    };
    expect(result.tools.map((t) => t.name)).toEqual([
      "design_scale",
      "component_render",
      "component_check",
      "design_export",
    ]);
    for (const t of result.tools) {
      expect(t.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    }
  });

  it("runs a tool", async () => {
    const res = await post({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "component_check",
        arguments: { spec: { name: "Save", kind: "button", label: "Save" } },
      },
    });
    const { result } = (await res.json()) as {
      result: { isError: boolean; content: [{ text: string }] };
    };
    expect(result.isError).toBe(false);
    expect(typeof JSON.parse(result.content[0].text).passes).toBe("boolean");
  });

  it("serves the view component_render names, with nothing loaded from the network", async () => {
    const rpc = async (method: string, params: object) =>
      ((await (await post({ jsonrpc: "2.0", id: 1, method, params })).json()) as { result: never })
        .result;
    const { tools } = (await rpc("tools/list", {})) as {
      tools: Array<{ name: string; _meta?: { ui: { resourceUri: string } } }>;
    };
    const uri = tools.find((t) => t.name === "component_render")?._meta?.ui.resourceUri;
    expect(uri).toBe("ui://diatomic/component.html");
    const { resources } = (await rpc("resources/list", {})) as { resources: unknown[] };
    expect(resources).toMatchObject([{ uri, mimeType: "text/html;profile=mcp-app" }]);
    const { contents } = (await rpc("resources/read", { uri })) as {
      contents: Array<{ mimeType: string; text: string }>;
    };
    expect(contents[0]?.mimeType).toBe("text/html;profile=mcp-app");
    expect(contents[0]?.text).toMatch(/^<!doctype html>/);
    expect(contents[0]?.text).not.toMatch(/https?:\/\/|@import|src=/);
  });

  it("keeps the largest render under clients' result limits, readable without the view", async () => {
    const res = await post({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "component_render",
        arguments: { spec: { name: "Save", kind: "button", label: "Save", icon: "leading" } },
      },
    });
    const { result } = (await res.json()) as {
      result: { content: [{ text: string }]; _meta: { "diatomic/view": { instances: unknown[] } } };
    };
    expect(result._meta["diatomic/view"].instances).toHaveLength(60);
    // About 4 characters a token: well under 25,000 tokens.
    expect(result.content[0].text.length).toBeLessThan(25_000);
    expect(JSON.parse(result.content[0].text)).toMatchObject({ component: "save", findings: [] });
  });

  it("serves health, the OpenAI challenge when set, and CORS", async () => {
    expect((await worker.fetch(new Request("https://x/healthz"), env)).status).toBe(200);
    expect(
      (await worker.fetch(new Request("https://x/.well-known/openai-apps-challenge"), env)).status,
    ).toBe(404);
    const challenge = await worker.fetch(
      new Request("https://x/.well-known/openai-apps-challenge"),
      { OPENAI_APPS_CHALLENGE: "tok" },
    );
    expect(await challenge.text()).toBe("tok");
    const pre = await worker.fetch(new Request("https://x/mcp", { method: "OPTIONS" }), env);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("rate limits by IP", async () => {
    const limited = await worker.fetch(
      new Request("https://x/mcp", { method: "POST", body: "{}" }),
      { LIMITER: { limit: async () => ({ success: false }) } },
    );
    expect(limited.status).toBe(429);
  });

  it("enforces POST-only, body size limit, security headers, and MCP App CSP", async () => {
    const getRes = await worker.fetch(new Request("https://x/mcp", { method: "GET" }), env);
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST, OPTIONS");
    expect(getRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getRes.headers.get("x-frame-options")).toBe("DENY");
    expect(getRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(getRes.headers.get("cache-control")).toBe("no-store");

    const huge = await worker.fetch(
      new Request("https://x/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "a".repeat(300 * 1024),
      }),
      env,
    );
    expect(huge.status).toBe(413);

    const viewRes = await post({
      jsonrpc: "2.0",
      id: 9,
      method: "resources/read",
      params: { uri: "ui://diatomic/component.html" },
    });
    const { result } = (await viewRes.json()) as { result: { contents: Array<{ text: string }> } };
    expect(result.contents[0]?.text).toContain('http-equiv="Content-Security-Policy"');
    expect(result.contents[0]?.text).toContain("connect-src 'none'");
  });
});
