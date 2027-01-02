/**
 * The Diatomic MCP server, without a transport: stdio and Node HTTP are in mcp-server.ts, and
 * the hosted server (apps/mcp) runs it on Cloudflare Workers. Imports nothing Node-only.
 * Import "@diatomic-app/cli/mcp-core".
 */

import {
  type AgentTool,
  COMPONENT_VIEW_URI,
  type ToolResult,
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
import { LIVE_VIEW_HTML } from "./live-view.js";

/** The view that runs one of the project's own components in the chat (component_show). */
export const LIVE_VIEW_URI = "ui://diatomic/live-component.html";
const MCP_APPS = "io.modelcontextprotocol/ui";
/** Where a result holds the data only its view needs (ToolResult.viewData). See component-view.ts. */
const VIEW_DATA = "diatomic/view";

type McpContent =
  { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** A result that differs by client: a live view where there is one, else a picture. */
export interface McpToolResult extends Omit<ToolResult, "content"> {
  content: McpContent[];
  /** For clients that show the tool's view: what to tell the model, and data only the view gets. */
  view?: { said: string; meta?: Record<string, unknown> };
  /** For the others: what the user sees instead, so the model doesn't say it's on screen. */
  noView?: string;
  /** For the others, or when asked for: a picture. */
  picture?: () => Promise<McpContent[]>;
  alwaysPicture?: boolean;
}

/** A tool that only a view calls: hidden from the model, and from clients without views. */
type McpTool = AgentTool & { viewOnly?: boolean };

export interface DiatomicMcpOptions {
  tools: readonly McpTool[];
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
  {
    uri: LIVE_VIEW_URI,
    name: "live-component-view",
    title: "Live component",
    description: "Runs one of the project's own components in the chat",
    html: LIVE_VIEW_HTML,
  },
];

// No csp domains: the view loads nothing, so the host can block all network access.
const VIEW_META = { ui: { prefersBorder: true, availableDisplayModes: ["inline"] } };

/**
 * An MCP server that offers Diatomic tools to any MCP client, such as Claude Code. Each tool's
 * JSON Schema is passed through as-is, and arguments are validated with the same checks the
 * agent loop uses before the tool runs.
 */
const TOOLS_GUIDE =
  "For a small change to an existing component, go straight to its source file. To change a token, a class or any text in several places, use source_change once instead of editing file by file. Before building new UI, call project_context (and brand_get if the project has brand guidelines) and read the closest pages and the docs that set rules, so new work reuses the project's components, brand rules and patterns. When prototyping a new or exploratory component, flag it with prototype_flag so it appears in the preview's Prototypes section separate from production components (and unflag it or export it into the project with design_export and outDir once ready). For brand guidelines, brand_study reads a document and brand_infer the project's own designs: pass save: true. The preview renders the project's real components and pages from source and updates as files change. If components fail to render because workspace packages or generated assets haven't been built yet, call project_build. Call design_scale for spacing and type sizes instead of inventing pixel values. When a frame says a component needs one of the app's providers, write diatomic/preview.tsx: a default export that wraps its children in the providers the app's entry sets up, with an in-memory router and sample data instead of network calls. It wraps every frame. A project's .storybook/preview decorators are used when there's no diatomic/preview.";

const LOCAL_INSTRUCTIONS = `Diatomic's design tools and live preview. To show the user a component or page of theirs, call component_show: apps with live views render it in the chat, without opening a browser, and its result says what the user sees. ${TOOLS_GUIDE}`;

/** For the agent answering in the browser preview's own chat, which shows only its text. */
export const PREVIEW_INSTRUCTIONS = `This conversation is the chat in Diatomic's browser preview. The user sees your text there, and next to it a canvas that runs the project's real components and pages from source. Edited and new components open and update on the canvas by themselves within a second or two. Nothing you render or look at appears in the chat, so never say a preview or picture is above or below: name the component on the canvas instead. To move a new component or change into focus on the canvas, call component_focus. To let the user see a new state or example there, save it with component_examples_save (after calling component_data) or generate/correct mocks from specs with component_examples_generate. To check a change that affects how something looks, call component_show once, after the edit: only you see its picture. ${TOOLS_GUIDE}`;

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

  /** Whether the client shows views. Undefined over stateless HTTP, where it hasn't said. */
  const showsViews = (): boolean | undefined => {
    const client = server.getClientCapabilities();
    return client && Boolean(client.extensions?.[MCP_APPS]);
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools
      .filter((tool) => !tool.viewOnly || showsViews())
      .map((tool) => ({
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
          : tool.viewOnly
            ? { _meta: { ui: { visibility: ["app"] } } }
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

  // How often each call failed in a row, to tell an agent that keeps repeating one.
  const failures = new Map<string, number>();
  const failed = (call: { name: string; arguments?: unknown }, content: McpContent[]) => {
    const key = `${call.name} ${JSON.stringify(call.arguments ?? {})}`;
    const count = (failures.get(key) ?? 0) + 1;
    failures.set(key, count);
    if (count > 1)
      content.push({
        type: "text",
        text: `This exact call has now failed ${count} times. Don't repeat it: change the arguments or the approach, or tell the user what's in the way.`,
      });
    return { content, isError: true };
  };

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
      const result = (await tool
        .execute(`mcp-${extra.requestId}`, args, extra.signal)
        .finally(() => onToolCall?.({ tool: tool.name, args, done: true }))) as McpToolResult;
      const views = showsViews();
      const content = [...result.content];
      if (result.isError) return failed(request.params, content);
      // What failed before may work after a change.
      if (!tool.annotations.readOnlyHint) failures.clear();
      if (views && result.view) content.push({ type: "text", text: result.view.said });
      else if (result.noView) content.push({ type: "text", text: result.noView });
      if (result.picture && (!views || result.alwaysPicture))
        content.push(...(await result.picture()));
      // Claude Code gives its model the structured data in place of the text, which is often
      // shorter and says more. So only views get it, and what the model doesn't need goes in
      // _meta, which no model reads.
      const forView = (tool.uiResource || tool.viewOnly) && views !== false;
      const structured = forView && isRecord(result.details);
      const meta = {
        ...(forView && result.viewData ? { [VIEW_DATA]: result.viewData } : {}),
        ...(views ? result.view?.meta : {}),
      };
      return {
        content,
        ...(structured
          ? {
              structuredContent: {
                ...(result.details as Record<string, unknown>),
                // The model may get this in place of the text, so it has to say it too.
                ...(views && result.view ? { note: result.view.said } : {}),
              },
            }
          : {}),
        ...(Object.keys(meta).length ? { _meta: meta } : {}),
        isError: false,
      };
    } catch (error) {
      return failed(request.params, [
        { type: "text", text: error instanceof Error ? error.message : String(error) },
      ]);
    }
  });

  return server;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
