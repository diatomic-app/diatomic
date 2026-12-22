/**
 * The hosted Diatomic MCP server, for Claude's and ChatGPT's app directories: the stateless
 * design tools (design_scale, component_render, component_check, design_export) over MCP's
 * Streamable HTTP transport at /mcp, statelessly, on Cloudflare Workers.
 *
 * It never reads files, runs commands or reaches the network, and keeps nothing between
 * requests. Logs hold the time, tool, status and duration of a request, never its arguments or
 * results (see diatomic.app/privacy).
 */

import { createStatelessDesignTools } from "@diatomic-app/agent/design-tools";
import { createDiatomicMcpServer } from "@diatomic-app/cli/mcp-core";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

export interface Env {
  /** Workers rate limiting binding: 60 requests a minute per IP. Absent in tests. */
  LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** OpenAI apps domain verification token, served at /.well-known/openai-apps-challenge. */
  OPENAI_APPS_CHALLENGE?: string;
  /** Version reported to clients. */
  VERSION?: string;
}

const INSTRUCTIONS =
  "Diatomic's design tools compute from their arguments: design_scale for spacing and type scales from a base and ratio, component_render to render a component spec in every variant and state with a theme, component_check for WCAG 2.2 accessibility findings, and design_export for DTCG JSON and CSS tokens. Colors and sizes come from the theme: write specs, never raw values. To render a project's own components live, install the Diatomic CLI (https://diatomic.app).";

// Not exported: Workers refuses to start when the entry module exports anything but handlers.
/** Maximum JSON-RPC request body accepted by /mcp (256 KB). */
const MAX_BODY_BYTES = 256 * 1024;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-session-id, mcp-protocol-version",
  "access-control-expose-headers": "mcp-session-id",
};

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
};

function withHeaders(res: Response, includeCors = false): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (includeCors) {
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  }
  return out;
}

function jsonRpcError(
  status: number,
  code: number,
  message: string,
  extraHeaders?: Record<string, string>,
): Response {
  return withHeaders(
    new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
      status,
      headers: { "content-type": "application/json", ...extraHeaders },
    }),
    true,
  );
}

/** Read a request body up to `limit` bytes without buffering unbounded input. */
async function readBodyLimited(req: Request, limit: number): Promise<Uint8Array | "too_large"> {
  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > limit) return "too_large";
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return "too_large";
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** The tool a JSON-RPC body calls, for the log. Only the name, never the arguments. */
function toolNameFromText(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as unknown;
    const first = (Array.isArray(body) ? body[0] : body) as {
      method?: unknown;
      params?: { name?: unknown };
    };
    if (first?.method === "tools/call" && typeof first.params?.name === "string")
      return first.params.name.slice(0, 64);
    return typeof first?.method === "string" ? first.method.slice(0, 64) : undefined;
  } catch {
    return undefined;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") {
      return withHeaders(new Response(null, { status: 204 }), true);
    }
    if (url.pathname === "/healthz") {
      return withHeaders(new Response("ok\n", { headers: { "content-type": "text/plain" } }));
    }
    if (url.pathname === "/.well-known/openai-apps-challenge") {
      return withHeaders(
        env.OPENAI_APPS_CHALLENGE
          ? new Response(env.OPENAI_APPS_CHALLENGE, { headers: { "content-type": "text/plain" } })
          : new Response("Not found\n", { status: 404 }),
      );
    }
    if (url.pathname === "/") return withHeaders(Response.redirect("https://diatomic.app", 302));
    if (url.pathname !== "/mcp") {
      return withHeaders(new Response("Not found\n", { status: 404 }));
    }
    if (req.method !== "POST") {
      return jsonRpcError(405, -32000, "Method not allowed", { allow: "POST, OPTIONS" });
    }

    const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
    if (env.LIMITER && !(await env.LIMITER.limit({ key: ip })).success) {
      return jsonRpcError(429, -32000, "Too many requests: try again in a minute", {
        "retry-after": "60",
      });
    }

    const bytes = await readBodyLimited(req, MAX_BODY_BYTES);
    if (bytes === "too_large") {
      return jsonRpcError(413, -32000, "Request body too large");
    }

    const started = Date.now();
    const text = new TextDecoder().decode(bytes);
    const tool = toolNameFromText(text);
    // Stateless: a fresh server and transport for every request, with no session.
    const server = createDiatomicMcpServer({
      tools: createStatelessDesignTools(),
      version: env.VERSION ?? "hosted",
      instructions: INSTRUCTIONS,
    });
    // No sessionIdGenerator: stateless. JSON responses, since nothing streams.
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    try {
      await server.connect(transport);
      const boundedReq = new Request(req.url, {
        method: "POST",
        headers: req.headers,
        body: text,
      });
      const res = await transport.handleRequest(boundedReq);
      console.log(
        JSON.stringify({ method: req.method, tool, status: res.status, ms: Date.now() - started }),
      );
      return withHeaders(res, true);
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  },
};
