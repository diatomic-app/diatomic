import { createServer, type Server as HttpServer, type IncomingMessage } from "node:http";
import { type AgentTool, validateArguments } from "@diatomic-app/agent";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export interface DiatomicMcpOptions {
  tools: readonly AgentTool[];
  version: string;
  /** Called when a tool starts and ends, e.g. to light up the preview frames it changes. */
  onToolCall?: (activity: { tool: string; args: unknown; done: boolean }) => void;
}

/**
 * An MCP server that offers Diatomic tools to any MCP client, such as Claude Code. Each tool's
 * JSON Schema is passed through as-is, and arguments are validated with the same checks the
 * agent loop uses before the tool runs.
 */
export function createDiatomicMcpServer({
  tools,
  version,
  onToolCall,
}: DiatomicMcpOptions): Server {
  const server = new Server(
    { name: "diatomic", title: "Diatomic", version, websiteUrl: "https://diatomic.app" },
    {
      capabilities: { tools: {} },
      instructions:
        "Diatomic's design tools and live preview. Before building UI, call project_context and read the closest pages and the docs that set rules, so new work reuses the project's components and patterns. The preview renders the project's real components and pages from source and updates as files change. Call design_scale for spacing and type sizes instead of inventing pixel values. When a frame says a component needs one of the app's providers, write diatomic/preview.tsx: a default-export component that wraps its children in the providers the app's entry sets up (read src/main.tsx, app/layout.tsx or pages/_app.tsx), with an in-memory router and sample data instead of network calls. It wraps every frame. A project's .storybook/preview decorators are used when there's no diatomic/preview.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      title: tool.label,
      description: tool.description,
      inputSchema: { ...tool.parameters, type: "object" as const },
      annotations: { title: tool.label, ...tool.annotations },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool) {
      return {
        content: [{ type: "text", text: `Unknown tool ${request.params.name}` }],
        isError: true,
      };
    }
    try {
      const args = validateArguments(tool.parameters, request.params.arguments ?? {}, tool.name);
      onToolCall?.({ tool: tool.name, args, done: false });
      const result = await tool
        .execute(`mcp-${extra.requestId}`, args, extra.signal)
        .finally(() => onToolCall?.({ tool: tool.name, args, done: true }));
      return {
        content: result.content,
        ...(isRecord(result.details) ? { structuredContent: result.details } : {}),
        isError: result.isError === true,
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      };
    }
  });

  return server;
}

/** Serve over stdin and stdout until the client disconnects. */
export async function serveStdio(options: DiatomicMcpOptions): Promise<void> {
  const server = createDiatomicMcpServer(options);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((done) => {
    server.onclose = () => done();
    process.stdin.once("end", () => done());
  });
  await server.connect(transport);
  await closed;
  await server.close();
}

export interface HttpOptions extends DiatomicMcpOptions {
  port: number;
  host: string;
  /** Path the MCP endpoint is served at. Default: /mcp. */
  path?: string;
}

/**
 * Serve over MCP's Streamable HTTP transport, statelessly: each request gets a fresh server, so
 * any number of instances can run behind a load balancer. `GET /healthz` answers "ok".
 *
 * Only offer tools here that are safe for anyone who can reach the URL: never file or shell
 * tools on a public host.
 */
export function createHttpServer(options: HttpOptions): HttpServer {
  const path = options.path ?? "/mcp";
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (url.pathname !== path) {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    if (req.method !== "POST") {
      // Stateless: no server-initiated streams and no sessions to delete.
      res.writeHead(405, { allow: "POST", "content-type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Method not allowed" },
          id: null,
        }),
      );
      return;
    }
    const server = createDiatomicMcpServer(options);
    const transport = new StreamableHTTPServerTransport({});
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      const body = await readJson(req);
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32700, message: "Parse error" },
            id: null,
          }),
        );
      }
    }
  });
}

/** Start {@link createHttpServer} and resolve once it is listening. */
export async function serveHttp(options: HttpOptions): Promise<HttpServer> {
  const server = createHttpServer(options);
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port, options.host, () => done());
  });
  return server;
}

const MAX_BODY = 1_000_000;

async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new Error("Request body too large");
  }
  return JSON.parse(raw);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
