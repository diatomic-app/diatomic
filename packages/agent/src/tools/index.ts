import type { AgentTool } from "../types.js";
import { createBashTool } from "./bash.js";
import { createComponentTools, type DesignToolOptions } from "./components.js";
import { createDesignScaleTool } from "./design-scale.js";
import { createEditTool } from "./edit.js";
import type { ToolOptions } from "./paths.js";
import { createReadTool } from "./read.js";
import { createWriteTool } from "./write.js";

export { createBashTool } from "./bash.js";
export { createComponentTools, type DesignToolOptions } from "./components.js";
export { createDesignScaleTool } from "./design-scale.js";
export { createEditTool } from "./edit.js";
export { resolvePath, type ToolOptions } from "./paths.js";
export { createReadTool } from "./read.js";
export { createWriteTool } from "./write.js";

/** File and shell tools plus the design tools, working in `options.cwd`. */
export function createDefaultTools(options: ToolOptions & DesignToolOptions = {}): AgentTool[] {
  return [
    createReadTool(options),
    createWriteTool(options),
    createEditTool(options),
    createBashTool(options),
    ...createDesignTools(options),
  ] as unknown as AgentTool[];
}

/**
 * Diatomic's design tools, without file or shell access. With a workspace they also list, save
 * and theme the project's components; without one they only compute.
 */
export function createDesignTools(options: DesignToolOptions = {}): AgentTool[] {
  return [createDesignScaleTool() as unknown as AgentTool, ...createComponentTools(options)];
}
