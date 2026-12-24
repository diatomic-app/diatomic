import { isAbsolute, relative, resolve } from "node:path";

/** Auto: the agent changes the project's files itself. Ask: the person says yes to each change. */
export type Mode = "auto" | "ask";

/** Something the agent wants to do that the person decides on. */
export interface Question {
  /** "edit" changes the design or a project file; "tool" is any other tool. */
  kind: "edit" | "command" | "tool";
  /** The file, the command or the tool. */
  detail: string;
  /** What would change, one line per line, each starting with "+", "-" or a space. */
  diff?: string;
}

export const OUTSIDE = "The preview's chat only lets agents work inside the project folder.";
export const DECLINED =
  "The person said no to this. Don't try it another way: ask what they'd like instead.";

/** Sent with each prompt in ask mode. It's part of the turn, so changing mode keeps the cache. */
export const ASK_NOTE =
  "(Ask mode: before you change anything, say in a sentence or two what you plan to change. If the request leaves a real choice open, ask about it and stop there. The person then allows or declines each change.)";

/** Tools that change something only with `save: true`. */
const SAVE_ON_REQUEST = new Set(["design_export", "brand_infer", "brand_study"]);

/**
 * What to ask about a call to one of Diatomic's own tools, or true for one that changes nothing.
 * Without its arguments, a call to a tool that can change something is asked about.
 */
export function designQuestion(
  tool: string,
  args: Record<string, unknown> | undefined,
  writeTools: readonly string[],
): Question | true {
  if (!writeTools.includes(tool)) return true;
  const known = args && Object.keys(args).length > 0 ? args : undefined;
  // These only return text unless they're told to save it.
  if (SAVE_ON_REQUEST.has(tool) && known && known.save !== true) return true;
  if (tool === "source_change" && known) {
    if (known.dryRun === true) return true;
    const changes = (Array.isArray(known.changes) ? known.changes : []) as Record<
      string,
      unknown
    >[];
    const files = [...new Set(changes.map((c) => String(c.files ?? "")).filter(Boolean))];
    return {
      kind: "edit",
      detail: files.join(", ") || "the project's source files",
      diff: clip(
        changes.flatMap((c) =>
          c.token
            ? [`+${c.scope ? `${c.scope} ` : ""}${c.token}: ${c.value}`]
            : [
                ...String(c.find ?? "")
                  .split("\n")
                  .map((l) => `-${l}`),
                ...String(c.replace ?? "")
                  .split("\n")
                  .map((l) => `+${l}`),
              ],
        ),
      ),
    };
  }
  const about = Object.entries(known ?? {}).map(
    ([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`,
  );
  const line = about.join(", ");
  const short = line.length > 200 ? `${line.slice(0, 199)}…` : line;
  return { kind: "edit", detail: short ? `${tool} (${short})` : tool };
}

export function inProject(cwd: string, path: string): boolean {
  const rel = relative(cwd, resolve(cwd, path));
  return !/^\.\.(?:[\\/]|$)/.test(rel) && !isAbsolute(rel);
}

/** Lines shown of one change. */
const MAX_LINES = 60;

const linesOf = (text: string) => {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

export function clip(lines: string[]): string {
  const more = lines.length - MAX_LINES;
  const shown = lines.slice(0, MAX_LINES).map((l) => (l.length > 300 ? `${l.slice(0, 299)}…` : l));
  if (more > 0) shown.push(` … ${more} more ${more === 1 ? "line" : "lines"}`);
  return shown.join("\n");
}

/** The lines that differ between two texts, with the unchanged start and end left out. */
export function lineDiff(before: string, after: string): string {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return clip([
    ...a.slice(start, a.length - end).map((l) => `-${l}`),
    ...b.slice(start, b.length - end).map((l) => `+${l}`),
  ]);
}
