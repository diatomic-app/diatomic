/**
 * Changes to a project's source, made from a short description of them: set a CSS variable, or
 * replace text wherever it occurs. An agent says once what changes, and doesn't have to read and
 * rewrite each file. All changes are worked out first, so if one doesn't fit, nothing is written.
 */

import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { walk } from "./infer.js";

export interface SourceChange {
  /** Text to find, exactly as written. */
  find?: string;
  /** What to put there. With regex, $1 is the first group. */
  replace?: string;
  /** `find` is a JavaScript regular expression. */
  regex?: boolean;
  /** A CSS variable to set instead, e.g. "--radius". */
  token?: string;
  /** Its new value. */
  value?: string;
  /** The rule the variable is set in, when there's more than one, e.g. ".dark". */
  scope?: string;
  /** Where: a file, a folder or a pattern such as "src/**\/*.tsx". */
  files?: string;
}

export interface SourceEdit {
  file: string;
  count: number;
  /** The first line that changed. */
  line: number;
  before: string;
  after: string;
}

const MAX_BYTES = 512 * 1024;
/** More places than this need `files`, to show it's meant. */
const MAX_UNSCOPED = 200;
const STYLES = new Set([".css", ".scss", ".sass", ".less", ".pcss", ".vue", ".svelte", ".astro"]);
const SOURCES = new Set([
  ...STYLES,
  ...[".tsx", ".jsx", ".ts", ".js", ".mjs", ".cjs", ".mts", ".cts", ".mdx", ".html"],
]);
const NEVER = /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/;

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a file is what `files` names: itself, in that folder, or a match for the pattern. */
export function fileMatcher(files: string): (file: string) => boolean {
  const pattern = files.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!pattern || pattern === ".") return () => true;
  if (!/[*?{]/.test(pattern)) return (file) => file === pattern || file.startsWith(`${pattern}/`);
  const source = pattern.replace(
    /\*\*\/|\*\*|\*|\?|\{([^{}]*)\}|[^*?{]+|\{/g,
    (part, choices?: string) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      if (choices !== undefined) return `(?:${choices.split(",").map(literal).join("|")})`;
      return literal(part);
    },
  );
  // A bare "*.css" means that file name in any folder.
  const regex = new RegExp(`^${pattern.includes("/") ? "" : "(?:.*/)?"}${source}$`);
  return (file) => regex.test(file);
}

interface Declaration {
  /** Where the value is. */
  start: number;
  end: number;
  scope: string[];
  value: string;
}

/** Every place a stylesheet sets a CSS variable, with the rules around it. */
export function declarationsOf(css: string, name: string): Declaration[] {
  const found: Declaration[] = [];
  const scope: string[] = [];
  let from = 0;
  let depth = 0;
  const end = (at: number) => {
    const statement = css.slice(from, at);
    const match = /^((?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*)(--[\w-]+)(\s*:\s*)([\s\S]*?)\s*$/.exec(
      statement,
    );
    if (match && match[2] === name) {
      const value = match[4] as string;
      const start = from + (match[1] as string).length + name.length + (match[3] as string).length;
      found.push({ start, end: start + value.length, scope: [...scope], value });
    }
  };
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close === -1 ? css.length : close + 1;
    } else if (c === '"' || c === "'") {
      // Skip a string, but not past its line: an apostrophe in a comment or in markup isn't one.
      let j = i + 1;
      while (j < css.length && css[j] !== c && css[j] !== "\n") j += css[j] === "\\" ? 2 : 1;
      if (css[j] === c) i = j;
    } else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth > 0) continue;
    else if (c === "{") {
      scope.push(
        css
          .slice(from, i)
          .replace(/\/\*[\s\S]*?\*\//g, " ")
          .replace(/^[\s\S]*<style[^>]*>/, "")
          .replace(/\s+/g, " ")
          .trim(),
      );
      from = i + 1;
    } else if (c === "}") {
      end(i);
      scope.pop();
      from = i + 1;
    } else if (c === ";") {
      end(i);
      from = i + 1;
    }
  }
  return found;
}

const inScope = (declaration: Declaration, scope: string) =>
  declaration.scope.some((s) =>
    s
      .split(",")
      .map((part) => part.trim())
      .includes(scope.replace(/\s+/g, " ").trim()),
  );

/** The files' text as the changes leave it, so a later change sees what an earlier one did. */
class Files {
  private texts = new Map<string, string | undefined>();
  readonly before = new Map<string, string>();
  constructor(
    private root: string,
    readonly names: string[],
  ) {}

  async read(file: string): Promise<string | undefined> {
    if (this.texts.has(file)) return this.texts.get(file);
    const path = join(this.root, file);
    let text: string | undefined;
    if (((await stat(path).catch(() => undefined))?.size ?? Infinity) <= MAX_BYTES) {
      const data = await readFile(path);
      const decoded = data.toString("utf8");
      // Writing back anything but UTF-8 text would damage it.
      if (!decoded.includes("\0") && Buffer.from(decoded).equals(data)) text = decoded;
    }
    this.texts.set(file, text);
    return text;
  }

  set(file: string, text: string): void {
    const now = this.texts.get(file);
    if (now !== undefined && !this.before.has(file)) this.before.set(file, now);
    this.texts.set(file, text);
  }

  changed(): [string, string][] {
    return [...this.before].flatMap(([file, before]) => {
      const now = this.texts.get(file) as string;
      return now === before ? [] : [[file, now] as [string, string]];
    });
  }
}

/** Swap the ranges of a text, and say what the first one's line looks like before and after. */
function splice(text: string, swaps: { start: number; end: number; to: string }[]) {
  let out = "";
  let at = 0;
  for (const s of swaps) {
    out += text.slice(at, s.start) + s.to;
    at = s.end;
  }
  out += text.slice(at);
  const first = swaps[0]?.start ?? 0;
  const lineAt = (t: string) => {
    const from = t.lastIndexOf("\n", first - 1) + 1;
    const to = t.indexOf("\n", first);
    return t.slice(from, to === -1 ? undefined : to).trim();
  };
  return {
    out,
    line: text.slice(0, first).split("\n").length,
    before: lineAt(text),
    after: lineAt(out),
  };
}

async function setToken(files: Files, names: string[], change: SourceChange, label: string) {
  const token = change.token as string;
  if (!/^--[\w-]+$/.test(token))
    throw new Error(`${label}: token must be a CSS variable, such as --radius`);
  const value = change.value?.trim();
  if (!value || /[;{}]/.test(value))
    throw new Error(`${label}: value must be the variable's new value, without ; or braces`);
  const found: { file: string; text: string; declaration: Declaration }[] = [];
  for (const file of names.filter((f) => STYLES.has(extname(f).toLowerCase()))) {
    const text = await files.read(file);
    if (text?.includes(token))
      for (const declaration of declarationsOf(text, token))
        found.push({ file, text, declaration });
  }
  const wanted = change.scope
    ? found.filter((f) => inScope(f.declaration, change.scope as string))
    : found;
  const places = found
    .map(
      (f) => `${f.file} ${f.declaration.scope.join(" ") || "(top level)"}: ${f.declaration.value}`,
    )
    .slice(0, 12)
    .join("; ");
  if (!wanted.length)
    throw new Error(
      found.length
        ? `${label}: ${token} isn't set in ${change.scope}. It's set in ${places}`
        : `${label}: no stylesheet sets ${token}`,
    );
  if (wanted.length > 1)
    throw new Error(
      `${label}: ${token} is set in more than one place. Pass scope or files to pick one: ${places}`,
    );
  const { file, text, declaration } = wanted[0] as (typeof wanted)[number];
  return [{ file, text, swaps: [{ start: declaration.start, end: declaration.end, to: value }] }];
}

async function replaceText(files: Files, names: string[], change: SourceChange, label: string) {
  const { find, replace } = change;
  if (!find || replace === undefined)
    throw new Error(`${label}: pass find and replace, or token and value`);
  let pattern: RegExp;
  try {
    pattern = new RegExp(change.regex ? find : literal(find), change.regex ? "gm" : "g");
  } catch (error) {
    throw new Error(`${label}: ${(error as Error).message}`);
  }
  const found: {
    file: string;
    text: string;
    swaps: { start: number; end: number; to: string }[];
  }[] = [];
  let total = 0;
  for (const file of names) {
    const text = await files.read(file);
    if (text === undefined) continue;
    const swaps = [...text.matchAll(pattern)]
      .filter((m) => m[0].length > 0)
      .map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
        to: change.regex
          ? replace.replace(/\$(\$|&|\d{1,2})/g, (_all, ref: string) =>
              ref === "$" ? "$" : ref === "&" ? m[0] : (m[Number(ref)] ?? ""),
            )
          : replace,
      }));
    if (swaps.length) found.push({ file, text, swaps });
    total += swaps.length;
  }
  if (!total)
    throw new Error(
      `${label}: ${JSON.stringify(find)} wasn't found in ${change.files ?? "the project's source"}`,
    );
  if (!change.files && total > MAX_UNSCOPED)
    throw new Error(
      `${label}: ${JSON.stringify(find)} occurs ${total} times in ${found.length} files. Pass files to say where to change it`,
    );
  return found;
}

/** Make the changes, or with `dryRun` only work them out. Throws, writing nothing, if one fails. */
export async function changeSource(
  root: string,
  changes: readonly SourceChange[],
  options: { dryRun?: boolean } = {},
): Promise<SourceEdit[]> {
  if (!changes.length) throw new Error("Pass at least one change");
  const names = (await walk(resolve(root), 20_000))
    .map((f) => relative(resolve(root), f).split(sep).join("/"))
    .filter((f) => !NEVER.test(basename(f)));
  const files = new Files(resolve(root), names);
  const edits: SourceEdit[] = [];
  for (const [i, change] of changes.entries()) {
    const label = changes.length > 1 ? `Change ${i + 1}` : "The change";
    const matches = change.files ? fileMatcher(change.files) : undefined;
    // Without `files`, only code and styles: a word may mean something else in docs or data.
    const where = names.filter((f) =>
      matches ? matches(f) : SOURCES.has(extname(f).toLowerCase()),
    );
    if (!where.length) throw new Error(`${label}: no file matches ${change.files}`);
    const found = change.token
      ? await setToken(files, where, change, label)
      : await replaceText(files, where, change, label);
    for (const { file, text, swaps } of found) {
      const { out, ...shown } = splice(text, swaps);
      files.set(file, out);
      edits.push({ file, count: swaps.length, ...shown });
    }
  }
  if (!options.dryRun)
    for (const [file, text] of files.changed()) await writeFile(join(resolve(root), file), text);
  return edits;
}

const MAX_SHOWN = 8;
const clip = (line: string) => (line.length > 120 ? `${line.slice(0, 119)}…` : line);

/** What changed, in a few lines: enough to check it without reading the files again. */
export function describeEdits(edits: readonly SourceEdit[], dryRun = false): string {
  const places = edits.reduce((sum, e) => sum + e.count, 0);
  const names = [...new Set(edits.map((e) => e.file))];
  const lines = [
    `${dryRun ? "Would change" : "Changed"} ${places} ${places === 1 ? "place" : "places"} in ${names.length} ${names.length === 1 ? "file" : "files"}${dryRun ? ". Nothing is written yet" : ""}.`,
  ];
  // Files where the same line became the same line say nothing new.
  const seen = new Set<string>();
  const shown = edits.filter((e) => {
    const key = `${e.before}\n${e.after}`;
    if (seen.has(key) || seen.size >= MAX_SHOWN) return false;
    seen.add(key);
    return true;
  });
  for (const e of shown)
    lines.push(`${e.file}:${e.line}`, `- ${clip(e.before)}`, `+ ${clip(e.after)}`);
  const rest = names.filter((f) => !shown.some((e) => e.file === f));
  if (rest.length)
    lines.push(
      `Also: ${rest.slice(0, 40).join(", ")}${rest.length > 40 ? `, and ${rest.length - 40} more` : ""}`,
    );
  return lines.join("\n");
}
