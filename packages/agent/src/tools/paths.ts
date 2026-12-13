import { isAbsolute, relative, resolve } from "node:path";

export interface ToolOptions {
  /** Folder the tools work in. Relative paths resolve against it. Default: process.cwd(). */
  cwd?: string;
  /** Let file tools touch paths outside `cwd`. Default: false. */
  allowOutsideCwd?: boolean;
}

/**
 * Resolve a model-supplied path. The path is untrusted model output, so unless the caller
 * allows it, anything outside the working folder is refused.
 */
export function resolvePath(path: string, options: ToolOptions = {}): string {
  const cwd = resolve(options.cwd ?? process.cwd());
  const full = resolve(cwd, path);
  if (!options.allowOutsideCwd) {
    const rel = relative(cwd, full);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`Path ${path} is outside the working folder ${cwd}`);
    }
  }
  return full;
}

export function text(value: string) {
  return { content: [{ type: "text" as const, text: value }] };
}
