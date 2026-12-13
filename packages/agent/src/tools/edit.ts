import { readFile, writeFile } from "node:fs/promises";
import type { AgentTool } from "../types.js";
import { resolvePath, type ToolOptions, text } from "./paths.js";

export function createEditTool(options: ToolOptions = {}): AgentTool<{
  path: string;
  oldText: string;
  newText: string;
}> {
  return {
    name: "edit",
    label: "Edit file",
    description:
      "Replace one exact piece of text in a file. oldText must occur exactly once, whitespace included: add surrounding lines to make it unique. Read the file first.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
      idempotentHint: false,
    },
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the working folder" },
        oldText: { type: "string", description: "Exact text to replace; must occur once" },
        newText: { type: "string", description: "Replacement text" },
      },
      required: ["path", "oldText", "newText"],
      additionalProperties: false,
    },
    executionMode: "sequential",
    async execute(_id, { path, oldText, newText }) {
      if (oldText.length === 0)
        throw new Error("oldText must not be empty; use write to create a file");
      const full = resolvePath(path, options);
      const data = await readFile(full, "utf8");
      const first = data.indexOf(oldText);
      if (first === -1) throw new Error(`oldText was not found in ${path}`);
      if (data.indexOf(oldText, first + 1) !== -1) {
        throw new Error(`oldText occurs more than once in ${path}; include more context`);
      }
      const updated = data.slice(0, first) + newText + data.slice(first + oldText.length);
      await writeFile(full, updated, "utf8");
      const line = data.slice(0, first).split("\n").length;
      return text(`Edited ${path} at line ${line}`);
    },
  };
}
