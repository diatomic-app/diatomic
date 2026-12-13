import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentTool } from "../types.js";
import { resolvePath, type ToolOptions, text } from "./paths.js";

export function createWriteTool(
  options: ToolOptions = {},
): AgentTool<{ path: string; content: string }> {
  return {
    name: "write",
    label: "Write file",
    description:
      "Create or overwrite a file with the given content. Missing parent folders are created. Prefer edit for changes to an existing file.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
      idempotentHint: true,
    },
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the working folder" },
        content: { type: "string", description: "The whole new file content" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    executionMode: "sequential",
    async execute(_id, { path, content }, signal) {
      const full = resolvePath(path, options);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, { encoding: "utf8", ...(signal ? { signal } : {}) });
      return text(`Wrote ${Buffer.byteLength(content)} bytes to ${path}`);
    },
  };
}
