import type { AgentTool } from "../types.js";
import { createBashTool } from "./bash.js";
import { createDesignScaleTool } from "./design-scale.js";
import { createEditTool } from "./edit.js";
import type { ToolOptions } from "./paths.js";
import { createReadTool } from "./read.js";
import { createWriteTool } from "./write.js";

export { createBashTool } from "./bash.js";
export { createDesignScaleTool } from "./design-scale.js";
export { createEditTool } from "./edit.js";
export { resolvePath, type ToolOptions } from "./paths.js";
export { createReadTool } from "./read.js";
export { createWriteTool } from "./write.js";

/** read, write, edit, bash and design_scale, working in `options.cwd`. */
export function createDefaultTools(options: ToolOptions = {}): AgentTool[] {
  return [
    createReadTool(options),
    createWriteTool(options),
    createEditTool(options),
    createBashTool(options),
    createDesignScaleTool(),
  ] as unknown as AgentTool[];
}

/** Diatomic's design tools only (no file or shell access): design_scale for now. */
export function createDesignTools(): AgentTool[] {
  return [createDesignScaleTool()] as unknown as AgentTool[];
}
