/**
 * Loading tools on demand. Every request to a model carries every tool's definition, and most
 * turns need a handful, so the rest are only named in tool_search until the model asks for them.
 *
 * What a request carries at its start must stay the same during a conversation, or the provider's
 * prompt cache is lost. So a loaded tool never joins the tool list: Claude gets it through the
 * API's own tool references (see providers/anthropic.ts), and other models read its definition in
 * tool_search's result and call it through tool_run.
 */

import { text } from "./tools/text.js";
import type { AgentTool, ToolCall } from "./types.js";

export const TOOL_SEARCH = "tool_search";
export const TOOL_RUN = "tool_run";

/** The tools most turns need. Any other is loaded on demand. */
const UPFRONT = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "design_scale",
  "project_scan",
  "project_context",
  "source_change",
  "brand_get",
  "component_data",
  "component_examples_save",
  "component_examples_generate",
  "component_focus",
]);
const MAX_FOUND = 5;

const definition = (tool: AgentTool) =>
  JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  });

/** The tools a query names, or else the ones whose name and description have most of its words. */
export function findTools(tools: readonly AgentTool[], query: string): AgentTool[] {
  const words = [...new Set(query.toLowerCase().match(/[a-z0-9_]+/g) ?? [])];
  const named = tools.filter((t) => words.includes(t.name));
  if (named.length) return named;
  return tools
    .map((tool) => {
      const name = tool.name.toLowerCase();
      const about = tool.description.toLowerCase();
      const score = words
        .filter((w) => w.length > 2)
        .reduce((sum, w) => sum + (name.includes(w) ? 3 : about.includes(w) ? 1 : 0), 0);
      return { tool, score };
    })
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_FOUND)
    .map((t) => t.tool);
}

/** Mark the tools few turns need as loaded on demand, and add the tool that loads them. */
export function withToolSearch(tools: readonly AgentTool[]): AgentTool[] {
  const all = tools.map((t) => (UPFRONT.has(t.name) ? t : { ...t, deferred: true }));
  const deferred = all.filter((t) => t.deferred);
  if (!deferred.length) return all;
  const names = deferred.map((t) => t.name).join(", ");
  return [
    ...all.filter((t) => !t.deferred),
    {
      name: TOOL_SEARCH,
      label: "Load tools",
      description: `Load tools that aren't in your list yet, before calling them: ${names}. Pass the names you need, all at once, or a few words about the task.`,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Tool names, separated by commas, or keywords" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async execute(_id, args) {
        const found = findTools(deferred, String(args.query));
        if (!found.length) throw new Error(`No tool matches. There are: ${names}`);
        return {
          ...text(
            `Call these by name if your client loaded them, or through ${TOOL_RUN}({ name, arguments }) if they are not in your tool list.\n${found.map(definition).join("\n")}`,
          ),
          details: { tools: found.map((t) => t.name) },
        };
      },
    },
    ...deferred,
  ];
}

/** The tools a tool_search result loaded, or none for any other result. */
export function loadedTools(result: { toolName: string; details?: unknown }): string[] {
  const names = (result.details as { tools?: unknown } | undefined)?.tools;
  return result.toolName === TOOL_SEARCH && Array.isArray(names) ? names.map(String) : [];
}

/** For models whose API can't load tools: one tool, always listed, that calls the loaded ones. */
export const TOOL_RUN_DEFINITION: Pick<AgentTool, "name" | "description" | "parameters"> = {
  name: TOOL_RUN,
  description: `Call a tool that ${TOOL_SEARCH} loaded.`,
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "The loaded tool's name" },
      arguments: { type: "object", description: "Its arguments, as its parameters describe" },
    },
    required: ["name", "arguments"],
    additionalProperties: false,
  },
};

/** The call a tool_run stands for. Any other call as it is. */
export function unwrapToolRun(call: ToolCall): ToolCall {
  if (call.name !== TOOL_RUN || typeof call.arguments.name !== "string") return call;
  let args = call.arguments.arguments ?? {};
  // Some models write the inner arguments as a JSON string.
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      // Left as text: the tool's own check says what's wrong with it.
    }
  }
  return { ...call, name: call.arguments.name, arguments: args as Record<string, unknown> };
}
