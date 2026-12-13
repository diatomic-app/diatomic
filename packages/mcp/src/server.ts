import { type AgentTool, validateArguments } from "@diatomic-app/agent";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export interface DiatomicMcpOptions {
  tools: readonly AgentTool[];
  version: string;
}

/**
 * An MCP server that offers Diatomic tools to any MCP client, such as Claude Code. Each tool's
 * JSON Schema is passed through as-is, and arguments are validated with the same checks the
 * agent loop uses before the tool runs.
 */
export function createDiatomicMcpServer({ tools, version }: DiatomicMcpOptions): Server {
  const server = new Server(
    { name: "diatomic", version },
    {
      capabilities: { tools: {} },
      instructions:
        "Diatomic's design tools. Call design_scale for spacing and type sizes instead of inventing pixel values.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      title: tool.label,
      description: tool.description,
      inputSchema: { ...tool.parameters, type: "object" as const },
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
      const result = await tool.execute(`mcp-${extra.requestId}`, args, extra.signal);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
