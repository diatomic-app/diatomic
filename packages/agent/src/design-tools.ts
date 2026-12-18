/**
 * The stateless design tools and what an MCP server needs to serve them, without the agent loop,
 * model providers, file tools or Vite. For hosts like Cloudflare Workers (the hosted MCP server).
 * Import "@diatomic-app/agent/design-tools".
 */

import { createDesignScaleTool } from "./tools/design-scale.js";
import { createSpecTools } from "./tools/spec-tools.js";
import type { AgentTool } from "./types.js";

export { createDesignScaleTool } from "./tools/design-scale.js";
export { COMPONENT_VIEW_URI, createSpecTools, type SpecToolContext } from "./tools/spec-tools.js";
export type { AgentTool, ToolResult } from "./types.js";
export { validateArguments } from "./validate.js";

/** design_scale, component_render, component_check and design_export, with no workspace. */
export function createStatelessDesignTools(): AgentTool[] {
  return [createDesignScaleTool() as unknown as AgentTool, ...createSpecTools()];
}
