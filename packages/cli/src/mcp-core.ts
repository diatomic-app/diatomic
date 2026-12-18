/**
 * The Diatomic MCP server, without a transport: stdio and Node HTTP are in mcp-server.ts, and
 * the hosted server (apps/mcp) runs it on Cloudflare Workers. Imports nothing Node-only.
 * Import "@diatomic-app/cli/mcp-core".
 */

import {
  type AgentTool,
  COMPONENT_VIEW_URI,
  validateArguments,
} from "@diatomic-app/agent/design-tools";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { COMPONENT_VIEW_HTML, MCP_APP_MIME_TYPE } from "./component-view.js";

export interface DiatomicMcpOptions {
  tools: readonly AgentTool[];
  version: string;
  /** Called when a tool starts and ends, e.g. to light up the preview frames it changes. */
  onToolCall?: (activity: { tool: string; args: unknown; done: boolean }) => void;
  /** Instructions for the client's model. Default: the local server's, about the live preview. */
  instructions?: string;
}

/** MCP App views, by URI. A tool names its view in uiResource. */
const VIEWS = [
  {
    uri: COMPONENT_VIEW_URI,
    name: "component-view",
    title: "Component preview",
    description: "Shows a rendered component in every variant and state, with its findings",
    html: COMPONENT_VIEW_HTML,
  },
];

// No csp domains: the view loads nothing, so the host can block all network access.
const VIEW_META = { ui: { prefersBorder: true, availableDisplayModes: ["inline"] } };

/**
 * An MCP server that offers Diatomic tools to any MCP client, such as Claude Code. Each tool's
 * JSON Schema is passed through as-is, and arguments are validated with the same checks the
 * agent loop uses before the tool runs.
 */
const LOCAL_INSTRUCTIONS =
  "Diatomic's design tools and live preview. Before building UI, call project_context (and brand_get if the project has brand guidelines) and read the closest pages and the docs that set rules, so new work reuses the project's components, brand rules and patterns. Use brand_study to interpret an existing brand guideline document (PDF, Markdown, HTML, URL), brand_infer to derive guidelines from the project's current designs, and brand_write to save diatomic/brand.md and diatomic/brand.json. The preview renders the project's real components and pages from source and updates as files change. Call design_scale for spacing and type sizes instead of inventing pixel values. When a frame says a component needs one of the app's providers, write diatomic/preview.tsx: a default-export component that wraps its children in the providers the app's entry sets up (read src/main.tsx, app/layout.tsx or pages/_app.tsx), with an in-memory router and sample data instead of network calls. It wraps every frame. A project's .storybook/preview decorators are used when there's no diatomic/preview.";

export function createDiatomicMcpServer({
  tools,
  version,
  onToolCall,
  instructions = LOCAL_INSTRUCTIONS,
}: DiatomicMcpOptions): Server {
  const server = new Server(
    { name: "diatomic", title: "Diatomic", version, websiteUrl: "https://diatomic.app" },
    {
      capabilities: { tools: {}, resources: {} },
      instructions,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      title: tool.label,
      description: tool.description,
      inputSchema: { ...tool.parameters, type: "object" as const },
      annotations: { title: tool.label, ...tool.annotations },
      // The flat key is the older form, which some clients still read.
      ...(tool.uiResource
        ? {
            _meta: {
              ui: { resourceUri: tool.uiResource },
              "ui/resourceUri": tool.uiResource,
            },
          }
        : {}),
    })),
  }));

  const views = VIEWS.filter((v) => tools.some((t) => t.uiResource === v.uri));
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: views.map(({ html: _html, ...view }) => ({
      ...view,
      mimeType: MCP_APP_MIME_TYPE,
      _meta: VIEW_META,
    })),
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const view = views.find((v) => v.uri === request.params.uri);
    if (!view)
      throw new McpError(ErrorCode.InvalidParams, `Unknown resource ${request.params.uri}`);
    return {
      contents: [{ uri: view.uri, mimeType: MCP_APP_MIME_TYPE, text: view.html, _meta: VIEW_META }],
    };
  });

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
