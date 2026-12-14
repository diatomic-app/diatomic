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

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, mcp-session-id, mcp-protocol-version, authorization",
  "access-control-expose-headers": "mcp-session-id",
};

function withCors(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  return out;
}

/** The tool a JSON-RPC body calls, for the log. Only the name, never the arguments. */
async function toolName(req: Request): Promise<string | undefined> {
  try {
    const body = (await req.clone().json()) as unknown;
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
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/healthz") return new Response("ok\n");
    if (url.pathname === "/.well-known/openai-apps-challenge") {
      return env.OPENAI_APPS_CHALLENGE
        ? new Response(env.OPENAI_APPS_CHALLENGE, { headers: { "content-type": "text/plain" } })
        : new Response("Not found\n", { status: 404 });
    }
    if (url.pathname === "/") return Response.redirect("https://diatomic.app", 302);
    if (url.pathname !== "/mcp") return new Response("Not found\n", { status: 404 });

    const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
    if (env.LIMITER && !(await env.LIMITER.limit({ key: ip })).success)
      return withCors(
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Too many requests: try again in a minute" },
            id: null,
          }),
          { status: 429, headers: { "content-type": "application/json", "retry-after": "60" } },
        ),
      );

    const started = Date.now();
    const tool = req.method === "POST" ? await toolName(req) : undefined;
    // Stateless: a fresh server and transport for every request, with no session.
    const server = createDiatomicMcpServer({
      tools: createStatelessDesignTools(),
      version: env.VERSION ?? "hosted",
      instructions: INSTRUCTIONS,
    });
    // No sessionIdGenerator: stateless. JSON responses, since nothing streams.
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    const res = await transport.handleRequest(req);
    console.log(
      JSON.stringify({ method: req.method, tool, status: res.status, ms: Date.now() - started }),
    );
    return withCors(res);
  },
};
