import { readFile } from "node:fs/promises";
import type { AgentTool } from "../types.js";
import { resolvePath, type ToolOptions, text } from "./paths.js";

const MAX_LINES = 2000;
const MAX_LINE_LENGTH = 2000;

export function createReadTool(options: ToolOptions = {}): AgentTool<{
  path: string;
  offset?: number;
  limit?: number;
}> {
  return {
    name: "read",
    label: "Read file",
    description: `Read a text file. Lines come back numbered from 1. At most ${MAX_LINES} lines are returned at a time: use offset and limit to page through longer files.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: true,
    },
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the working folder" },
        offset: { type: "integer", description: "First line to return, from 1" },
        limit: { type: "integer", description: "Most lines to return" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    async execute(_id, { path, offset, limit }, signal) {
      const full = resolvePath(path, options);
      const data = await readFile(full, { encoding: "utf8", ...(signal ? { signal } : {}) });
      const lines = data.split("\n");
      const start = Math.max(1, offset ?? 1);
      const count = Math.min(limit ?? MAX_LINES, MAX_LINES);
      const slice = lines.slice(start - 1, start - 1 + count);
      if (slice.length === 0)
        return text(`(${path} has ${lines.length} lines; none from line ${start})`);
      const body = slice
        .map((line, i) => {
          const shown = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line;
          return `${String(start + i).padStart(6)}\t${shown}`;
        })
        .join("\n");
      const end = start + slice.length - 1;
      const more = end < lines.length ? `\n(showing lines ${start}-${end} of ${lines.length})` : "";
      return text(body + more);
    },
  };
}
