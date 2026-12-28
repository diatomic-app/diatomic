/**
 * A Diatomic workspace on disk: a `diatomic/` folder in the project with `theme.json` and one
 * JSON spec per component in `components/`. Plain files, so people and agents can edit them,
 * and git can review them.
 */

import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkComponent, type Finding } from "./a11y.js";
import { type BrandGuidelines, checkBrandCompliance, loadBrand } from "./brand.js";
import { ADAPTERS } from "./frameworks.js";
import { type ProjectScan, scanProject } from "./infer.js";
import { type LoadedRules, loadRules } from "./rule-sets.js";
import { type ComponentSpec, type NormalizedSpec, normalizeSpec } from "./spec.js";
import { DEFAULT_THEME, resolveTheme, type Theme, type Tokens, tokensFor } from "./theme.js";

export const WORKSPACE_DIR = "diatomic";

/**
 * Read a JSON file. A missing file is `undefined`; a file that exists but can't be read or
 * parsed throws, so a caller never mistakes a broken file for an empty one and overwrites it.
 */
async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} isn't valid JSON (${(error as Error).message}). Fix or delete it.`);
  }
}

/** Write a file whole or not at all: to a temporary file first, then renamed over the target. */
async function writeAtomic(path: string, body: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(tmp, body, "utf8");
  await rename(tmp, path);
}

const writeJson = (path: string, value: unknown) =>
  writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);

/**
 * Run read-change-write steps on one file one at a time, so the browser and the agent editing
 * the same workspace at once can't drop each other's changes.
 */
const queues = new Map<string, Promise<unknown>>();
function serialized<T>(key: string, step: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(step, step);
  const settled = next.catch(() => {});
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return next;
}

export interface LoadedComponent {
  file: string;
  spec?: NormalizedSpec;
  /** Set when the file can't be read or isn't a valid spec. */
  error?: string;
  findings: Finding[];
}

export interface Workspace {
  root: string;
  theme: Theme;
  themeError?: string;
  /** Workspace files that exist but couldn't be read, such as a broken comments.json. */
  fileErrors: string[];
  tokens: Tokens;
  components: LoadedComponent[];
  layout: Layout;
  comments: Comment[];
  /** Components flagged as prototypes in diatomic/prototypes.json. */
  prototypes: PrototypeEntry[];
  /** The team's rule sets from diatomic/rules/, combined into the thresholds the checks use. */
  rules: LoadedRules;
  /** Brand guidelines from diatomic/brand.json, when saved. */
  brand?: BrandGuidelines;
}

/** A component flagged as a prototype (by an agent or the user). Saved in diatomic/prototypes.json. */
export interface PrototypeEntry {
  /** Frame slug, e.g. "pricing-card" or "button". */
  slug: string;
  /** Optional relative source file path (e.g. "src/components/PricingCard.tsx"). */
  file?: string;
  /** Optional display name. */
  name?: string;
  /** Optional short note describing what is being prototyped. */
  note?: string;
  flaggedAt: string;
}

const PROTOTYPES_FILE = "prototypes.json";

function normalizePrototype(raw: unknown): PrototypeEntry | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const slug = typeof r.slug === "string" ? r.slug.trim() : "";
  if (!slug) return undefined;
  const file = typeof r.file === "string" && r.file.trim() ? r.file.trim() : undefined;
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : undefined;
  const note =
    typeof r.note === "string" && r.note.trim() ? r.note.trim().slice(0, 280) : undefined;
  const flaggedAt =
    typeof r.flaggedAt === "string" && r.flaggedAt.trim()
      ? r.flaggedAt.trim()
      : new Date().toISOString();
  return {
    slug,
    ...(file ? { file } : {}),
    ...(name ? { name } : {}),
    ...(note ? { note } : {}),
    flaggedAt,
  };
}

/** Prototypes on disk. Throws if prototypes.json exists but is broken, rather than losing it. */
export async function loadPrototypes(root: string): Promise<PrototypeEntry[]> {
  const raw = await readJson(join(root, PROTOTYPES_FILE));
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("prototypes.json must be a list of prototypes");
  return raw.map(normalizePrototype).filter((p): p is PrototypeEntry => p !== undefined);
}

async function writePrototypes(root: string, entries: PrototypeEntry[]): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeJson(join(root, PROTOTYPES_FILE), entries);
}

/** Match a frame (by slug, file, or name) against the saved prototype list. */
export function matchPrototype(
  target: { slug: string; file?: string; name?: string },
  prototypes: readonly PrototypeEntry[],
): PrototypeEntry | undefined {
  const slug = target.slug.toLowerCase();
  const file = target.file?.replace(/\\/g, "/").toLowerCase();
  const name = target.name?.toLowerCase();
  return prototypes.find((p) => {
    if (p.slug.toLowerCase() === slug) return true;
    const pFile = p.file?.replace(/\\/g, "/").toLowerCase();
    if (
      file &&
      pFile &&
      (pFile === file || file.endsWith(`/${pFile}`) || pFile.endsWith(`/${file}`))
    )
      return true;
    if (name && p.name && p.name.toLowerCase() === name) return true;
    return false;
  });
}

/** Flag a component as a prototype (upserts by slug or file). */
export async function flagPrototype(
  root: string,
  input: { slug: string; file?: string; name?: string; note?: string },
): Promise<PrototypeEntry[]> {
  const slug = input.slug.trim();
  if (!slug) throw new Error("Prototype slug is required");
  return serialized(join(root, PROTOTYPES_FILE), async () => {
    const existing = await loadPrototypes(root);
    const file = input.file?.trim().replace(/\\/g, "/") || undefined;
    const name = input.name?.trim() || undefined;
    const note = input.note?.trim().slice(0, 280) || undefined;
    const nextEntry: PrototypeEntry = {
      slug,
      ...(file ? { file } : {}),
      ...(name ? { name } : {}),
      ...(note ? { note } : {}),
      flaggedAt: new Date().toISOString(),
    };
    const filtered = existing.filter((p) => {
      if (p.slug.toLowerCase() === slug.toLowerCase()) return false;
      if (file && p.file?.toLowerCase() === file.toLowerCase()) return false;
      return true;
    });
    const next = [nextEntry, ...filtered];
    await writePrototypes(root, next);
    return next;
  });
}

/** Remove a component's prototype flag by slug, file path, or name. */
export async function unflagPrototype(
  root: string,
  target: string,
): Promise<{ prototypes: PrototypeEntry[]; removed: boolean }> {
  const q = target.trim().replace(/\\/g, "/").toLowerCase();
  if (!q) return { prototypes: await loadPrototypes(root), removed: false };
  return serialized(join(root, PROTOTYPES_FILE), async () => {
    const existing = await loadPrototypes(root);
    const next = existing.filter((p) => {
      if (p.slug.toLowerCase() === q) return false;
      if (p.file && p.file.replace(/\\/g, "/").toLowerCase() === q) return false;
      if (p.name && p.name.toLowerCase() === q) return false;
      return true;
    });
    const removed = next.length !== existing.length;
    if (removed) await writePrototypes(root, next);
    return { prototypes: next, removed };
  });
}

/** The component or element inside a frame that a comment is about. */
export interface CommentTarget {
  kind: "component" | "element";
  /** The component's name, or the element's tag. */
  name: string;
  file?: string;
  line?: number;
  /** The element's label or text. */
  text?: string;
}

/** A comment pinned to a component frame on the canvas. Saved in diatomic/comments.json. */
export interface Comment {
  id: string;
  /** The component it's pinned to. */
  slug: string;
  /** Pin position inside the frame, in frame pixels. */
  x: number;
  y: number;
  /** What it's about, when it was left on something inside the frame. */
  target?: CommentTarget;
  text: string;
  author: string;
  createdAt: string;
  resolved: boolean;
  replies: { author: string; text: string; createdAt: string }[];
}

const MAX_COMMENT = 4000;

/** Comments on disk. Throws if comments.json exists but is broken, rather than losing it. */
export async function loadComments(root: string): Promise<Comment[]> {
  const raw = await readJson(join(root, "comments.json"));
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("comments.json must be a list of comments");
  return raw.filter((c) => c && typeof c.id === "string") as Comment[];
}

async function writeComments(root: string, comments: Comment[]): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeJson(join(root, "comments.json"), comments);
}

function commentText(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new Error("A comment needs text");
  return text.trim().slice(0, MAX_COMMENT);
}

/** A target from the browser, or undefined when it doesn't name anything. */
function commentTarget(input: unknown): CommentTarget | undefined {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const line = (v: unknown, max: number) =>
    typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
  const name = line(raw.name, 100);
  if (!name) return undefined;
  const file = line(raw.file, 300);
  const text = line(raw.text, 100);
  return {
    kind: raw.kind === "component" ? "component" : "element",
    name,
    ...(file ? { file } : {}),
    ...(typeof raw.line === "number" && Number.isInteger(raw.line) && raw.line > 0
      ? { line: raw.line }
      : {}),
    ...(text ? { text } : {}),
  };
}

export async function addComment(
  root: string,
  input: {
    slug: unknown;
    x?: unknown;
    y?: unknown;
    target?: unknown;
    text: unknown;
    author?: string;
  },
): Promise<Comment> {
  if (typeof input.slug !== "string" || !/^[a-z0-9-]{1,60}$/.test(input.slug))
    throw new Error("slug must name a component");
  const slug = input.slug;
  const coord = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1e5, Math.round(v))) : 0;
  const target = commentTarget(input.target);
  return serialized(join(root, "comments.json"), async () => {
    const comments = await loadComments(root);
    const comment: Comment = {
      id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      slug,
      x: coord(input.x),
      y: coord(input.y),
      ...(target ? { target } : {}),
      text: commentText(input.text),
      author: input.author ?? "you",
      createdAt: new Date().toISOString(),
      resolved: false,
      replies: [],
    };
    comments.push(comment);
    await writeComments(root, comments);
    return comment;
  });
}

/** Reply to a comment and/or resolve or reopen it. */
export async function updateComment(
  root: string,
  id: string,
  change: { reply?: unknown; resolved?: unknown; author?: string },
): Promise<Comment> {
  return serialized(join(root, "comments.json"), async () => {
    const comments = await loadComments(root);
    const comment = comments.find((c) => c.id === id);
    if (!comment) throw new Error(`No comment with id ${id}`);
    if (change.reply !== undefined) {
      comment.replies = [
        ...(comment.replies ?? []),
        {
          author: change.author ?? "you",
          text: commentText(change.reply),
          createdAt: new Date().toISOString(),
        },
      ];
    }
    if (typeof change.resolved === "boolean") comment.resolved = change.resolved;
    await writeComments(root, comments);
    return comment;
  });
}

/** A component or subcomponent picked from a preview frame (diatomic/selections.json). */
export interface SelectedElement {
  id: string;
  slug: string;
  frameName?: string;
  frameFile?: string;
  tag: string;
  component?: string;
  label?: string;
  selector: string;
  variant?: string;
  html?: string;
  styles?: Record<string, string>;
  rect?: { x: number; y: number; width: number; height: number };
  source?: { fileName: string; lineNumber?: number; columnNumber?: number };
  note?: string;
  createdAt: string;
}

const MAX_SELECTIONS = 12;

export async function loadSelections(root: string): Promise<SelectedElement[]> {
  const raw = await readJson(join(root, "selections.json"));
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (s) => s && typeof s.id === "string" && typeof s.slug === "string",
  ) as SelectedElement[];
}

async function writeSelections(root: string, selections: SelectedElement[]): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeJson(join(root, "selections.json"), selections);
}

export async function addSelection(
  root: string,
  input: Omit<SelectedElement, "id" | "createdAt">,
): Promise<SelectedElement[]> {
  if (typeof input.slug !== "string" || !/^[a-z0-9-]{1,60}$/.test(input.slug))
    throw new Error("slug must name a component");
  if (typeof input.tag !== "string" || !input.tag.trim()) throw new Error("tag is required");
  if (typeof input.selector !== "string" || !input.selector.trim())
    throw new Error("selector is required");
  return serialized(join(root, "selections.json"), async () => {
    const existing = await loadSelections(root);
    const filtered = existing.filter(
      (s) => !(s.slug === input.slug && s.selector === input.selector),
    );
    const item: SelectedElement = {
      ...input,
      id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      createdAt: new Date().toISOString(),
    };
    const next = [...filtered, item].slice(-MAX_SELECTIONS);
    await writeSelections(root, next);
    return next;
  });
}

export async function removeSelection(root: string, id: string): Promise<SelectedElement[]> {
  return serialized(join(root, "selections.json"), async () => {
    const next = (await loadSelections(root)).filter((s) => s.id !== id);
    await writeSelections(root, next);
    return next;
  });
}

export async function clearSelections(root: string): Promise<SelectedElement[]> {
  return serialized(join(root, "selections.json"), async () => {
    await writeSelections(root, []);
    return [];
  });
}

export function formatSelectionsContext(selections: SelectedElement[]): string {
  if (!selections.length) return "";
  const lines = ["<selected_elements>"];
  selections.forEach((s, i) => {
    const title = s.component ? `${s.component} <${s.tag}>` : `<${s.tag}>`;
    const head = `[${i + 1}] ${s.frameName || s.slug}: ${title}${s.label ? ` "${s.label}"` : ""}`;
    lines.push(head);
    if (s.frameFile) lines.push(`  frameFile: ${s.frameFile}`);
    if (s.source?.fileName) {
      const loc = s.source.lineNumber
        ? `${s.source.fileName}:${s.source.lineNumber}`
        : s.source.fileName;
      lines.push(`  source: ${loc}`);
    }
    if (s.variant) lines.push(`  variant: ${s.variant}`);
    lines.push(`  selector: ${s.selector}`);
    if (s.rect)
      lines.push(`  rect: ${s.rect.width}x${s.rect.height} at (${s.rect.x}, ${s.rect.y})`);
    if (s.note) lines.push(`  note: ${s.note}`);
  });
  lines.push("</selected_elements>");
  return lines.join("\n");
}

/** A freehand stroke drawn on a component frame for visual reference. */
export interface CanvasStroke {
  points: Array<{ x: number; y: number }>;
  color?: string;
  width?: number;
}

/** A drawing pinned to a component frame on the canvas. Saved in diatomic/drawings.json. */
export interface CanvasDrawing {
  id: string;
  slug: string;
  frameName?: string;
  frameFile?: string;
  width: number;
  height: number;
  strokes: CanvasStroke[];
  note?: string;
  createdAt: string;
}

const MAX_DRAWINGS = 12;

export async function loadDrawings(root: string): Promise<CanvasDrawing[]> {
  const raw = await readJson(join(root, "drawings.json"));
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d) => d && typeof d.id === "string" && typeof d.slug === "string" && Array.isArray(d.strokes),
  ) as CanvasDrawing[];
}

async function writeDrawings(root: string, drawings: CanvasDrawing[]): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeJson(join(root, "drawings.json"), drawings);
}

export async function addDrawing(
  root: string,
  input: Omit<CanvasDrawing, "id" | "createdAt">,
): Promise<CanvasDrawing[]> {
  if (typeof input.slug !== "string" || !/^[a-z0-9-]{1,60}$/.test(input.slug))
    throw new Error("slug must name a component");
  if (!Array.isArray(input.strokes) || input.strokes.length === 0)
    throw new Error("strokes must be a non-empty list");
  if (
    typeof input.width !== "number" ||
    input.width <= 0 ||
    typeof input.height !== "number" ||
    input.height <= 0
  )
    throw new Error("width and height must be positive numbers");
  const strokes: CanvasStroke[] = input.strokes
    .filter((s) => s && Array.isArray(s.points) && s.points.length > 0)
    .map((s) => ({
      points: s.points
        .filter((p) => p && typeof p.x === "number" && typeof p.y === "number")
        .map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })),
      ...(typeof s.color === "string" ? { color: s.color } : {}),
      ...(typeof s.width === "number" ? { width: s.width } : {}),
    }))
    .filter((s) => s.points.length > 0);
  if (strokes.length === 0) throw new Error("strokes must contain valid points");

  return serialized(join(root, "drawings.json"), async () => {
    const existing = await loadDrawings(root);
    const note =
      typeof input.note === "string" && input.note.trim() ? input.note.trim() : undefined;
    const item: CanvasDrawing = {
      slug: input.slug,
      ...(input.frameName ? { frameName: input.frameName } : {}),
      ...(input.frameFile ? { frameFile: input.frameFile } : {}),
      width: Math.round(input.width),
      height: Math.round(input.height),
      strokes,
      ...(note ? { note } : {}),
      id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      createdAt: new Date().toISOString(),
    };
    const next = [...existing, item].slice(-MAX_DRAWINGS);
    await writeDrawings(root, next);
    return next;
  });
}

export async function removeDrawing(root: string, id: string): Promise<CanvasDrawing[]> {
  return serialized(join(root, "drawings.json"), async () => {
    const next = (await loadDrawings(root)).filter((d) => d.id !== id);
    await writeDrawings(root, next);
    return next;
  });
}

export async function clearDrawings(root: string, slug?: string): Promise<CanvasDrawing[]> {
  return serialized(join(root, "drawings.json"), async () => {
    const next = slug ? (await loadDrawings(root)).filter((d) => d.slug !== slug) : [];
    await writeDrawings(root, next);
    return next;
  });
}

export function formatDrawingsContext(drawings: CanvasDrawing[]): string {
  if (!drawings.length) return "";
  const lines = ["<canvas_drawings>"];
  drawings.forEach((d, i) => {
    lines.push(`[${i + 1}] ${d.frameName || d.slug} (${d.slug}) — ${d.strokes.length} stroke(s)`);
    if (d.frameFile) lines.push(`  frameFile: ${d.frameFile}`);
    if (d.note) lines.push(`  note: ${d.note}`);
    lines.push(`  canvas: ${d.width}x${d.height}`);
  });
  lines.push("</canvas_drawings>");
  return lines.join("\n");
}

/** How frames sit on the preview canvas. Saved in diatomic/layout.json. */
export interface Layout {
  /** Where frames without a saved position go. */
  arrange: "grid" | "row" | "column";
  /** Frame positions on the canvas, by component slug, in canvas pixels. */
  frames: Record<string, { x: number; y: number }>;
  /** Components whose frame shows every state instead of live, clickable components. */
  expanded: string[];
  /** Pages shown alone instead of inside the app's layout or shell (the default). */
  alone: string[];
}

export const ARRANGEMENTS = ["grid", "row", "column"] as const;

/** Check a layout from disk or the browser; drops anything malformed rather than failing. */
export function normalizeLayout(input: unknown): Layout {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Partial<Layout>;
  const arrange = ARRANGEMENTS.includes(raw.arrange as Layout["arrange"])
    ? (raw.arrange as Layout["arrange"])
    : "grid";
  const frames: Layout["frames"] = {};
  if (raw.frames && typeof raw.frames === "object") {
    for (const [slug, pos] of Object.entries(raw.frames)) {
      const { x, y } = (pos ?? {}) as { x?: unknown; y?: unknown };
      if (
        /^[a-z0-9-]{1,60}$/.test(slug) &&
        typeof x === "number" &&
        typeof y === "number" &&
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Math.abs(x) < 1e6 &&
        Math.abs(y) < 1e6
      ) {
        frames[slug] = { x: Math.round(x), y: Math.round(y) };
      }
    }
  }
  const slugs = (list: unknown) =>
    Array.isArray(list)
      ? [...new Set(list.filter((x) => typeof x === "string" && /^[a-z0-9-]{1,60}$/.test(x)))]
      : [];
  return { arrange, frames, expanded: slugs(raw.expanded), alone: slugs(raw.alone) };
}

/** The canvas layout. Throws if layout.json exists but is broken, rather than losing it. */
export async function loadLayout(root: string): Promise<Layout> {
  return normalizeLayout((await readJson(join(root, "layout.json"))) ?? {});
}

export async function saveLayout(root: string, input: unknown): Promise<Layout> {
  const layout = normalizeLayout(input);
  await mkdir(root, { recursive: true });
  await serialized(join(root, "layout.json"), () => writeJson(join(root, "layout.json"), layout));
  return layout;
}

export function workspaceRoot(cwd: string): string {
  return join(cwd, WORKSPACE_DIR);
}

export async function loadWorkspace(root: string): Promise<Workspace> {
  let theme = resolveTheme();
  let themeError: string | undefined;
  const fileErrors: string[] = [];
  try {
    theme = resolveTheme(((await readJson(join(root, "theme.json"))) ?? {}) as Partial<Theme>);
  } catch (error) {
    themeError = `theme.json: ${(error as Error).message}`;
    fileErrors.push(themeError);
  }
  const tokens = tokensFor(theme);
  const rules = await loadRules(root);
  fileErrors.push(...rules.errors);
  let brand: BrandGuidelines | undefined;
  try {
    brand = await loadBrand(root);
  } catch (error) {
    fileErrors.push(`brand.json: ${(error as Error).message}`);
  }
  const dir = join(root, "components");
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  } catch {
    files = [];
  }
  const components: LoadedComponent[] = [];
  for (const file of files) {
    try {
      const spec = normalizeSpec(JSON.parse(await readFile(join(dir, file), "utf8")));
      components.push({
        file,
        spec,
        findings: [
          ...checkComponent(spec, tokens, rules.thresholds),
          ...checkBrandCompliance(spec, tokens, brand),
        ],
      });
    } catch (error) {
      components.push({ file, error: (error as Error).message, findings: [] });
    }
  }
  let layout = normalizeLayout({});
  try {
    layout = await loadLayout(root);
  } catch (error) {
    fileErrors.push(`layout.json: ${(error as Error).message}`);
  }
  let comments: Comment[] = [];
  try {
    comments = await loadComments(root);
  } catch (error) {
    fileErrors.push(`comments.json: ${(error as Error).message}`);
  }
  let prototypes: PrototypeEntry[] = [];
  try {
    prototypes = await loadPrototypes(root);
  } catch (error) {
    fileErrors.push(`prototypes.json: ${(error as Error).message}`);
  }
  return {
    root,
    rules,
    theme,
    fileErrors,
    tokens,
    components,
    layout,
    comments,
    prototypes,
    ...(brand ? { brand } : {}),
    ...(themeError ? { themeError } : {}),
  };
}

/** Validate a spec and write it to components/<slug>.json. Returns the normalized spec and path. */
export async function saveComponent(
  root: string,
  input: ComponentSpec | unknown,
): Promise<{ spec: NormalizedSpec; path: string }> {
  const spec = normalizeSpec(input);
  const dir = join(root, "components");
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${spec.slug}.json`);
  const { slug: _slug, ...stored } = spec;
  await writeJson(path, stored);
  return { spec, path };
}

export async function saveTheme(root: string, partial: Partial<Theme>): Promise<Theme> {
  return serialized(join(root, "theme.json"), () => writeTheme(root, partial));
}

async function writeTheme(root: string, partial: Partial<Theme>): Promise<Theme> {
  // A broken theme.json throws here instead of being replaced with defaults.
  const current = ((await readJson(join(root, "theme.json"))) ?? {}) as Partial<Theme>;
  // Only known fields, each of the right type; tokensFor then checks the values.
  const known: Partial<Theme> = {};
  for (const [key, value] of Object.entries(partial ?? {})) {
    if (!(key in DEFAULT_THEME)) throw new Error(`Unknown theme field: ${key}`);
    const want = typeof DEFAULT_THEME[key as keyof Theme];
    if (typeof value !== want) throw new Error(`${key} must be a ${want}`);
    (known as Record<string, unknown>)[key] = value;
  }
  const theme = resolveTheme({ ...current, ...known });
  tokensFor(theme);
  await mkdir(root, { recursive: true });
  await writeJson(join(root, "theme.json"), theme);
  return theme;
}

export const STARTER_COMPONENTS: ComponentSpec[] = [
  {
    name: "Button",
    kind: "button",
    label: "Save changes",
    variants: { intent: ["primary", "secondary", "neutral", "danger"], size: ["sm", "md", "lg"] },
  },
  {
    name: "Icon button",
    kind: "button",
    label: "Add item",
    icon: "only",
    variants: { intent: ["primary", "neutral"], size: ["sm", "md"] },
  },
  {
    name: "Text field",
    kind: "input",
    label: "Email",
    placeholder: "you@example.com",
    description: "We'll never share it.",
    variants: { size: ["md"] },
  },
  {
    name: "Card",
    kind: "card",
    label: "Starter plan",
    description: "Everything you need to try Diatomic.",
    variants: { size: ["md"] },
  },
  { name: "Badge", kind: "badge", label: "New" },
];

function canonicalSpec(spec: ComponentSpec): string {
  const { slug: _slug, ...rest } = normalizeSpec(spec);
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, val]) => [k, sort(val)]),
          )
        : v;
  return JSON.stringify(sort(rest));
}

const STARTER_KEYS = new Set(STARTER_COMPONENTS.map(canonicalSpec));
const STARTER_FILES = new Set(STARTER_COMPONENTS.map((s) => `${normalizeSpec(s).slug}.json`));

function isUntouchedStarter(spec: ComponentSpec): boolean {
  try {
    return STARTER_KEYS.has(canonicalSpec(spec));
  } catch {
    return false;
  }
}

function hasLiveComponents(scan: ProjectScan): boolean {
  return scan.components.some((c) => ADAPTERS[c.framework].live);
}

async function pruneUntouchedStarters(root: string): Promise<string[]> {
  const removed: string[] = [];
  const dir = join(root, "components");
  for (const file of await readdir(dir).catch(() => [] as string[])) {
    if (!STARTER_FILES.has(file)) continue;
    let spec: ComponentSpec | undefined;
    try {
      spec = (await readJson(join(dir, file))) as ComponentSpec | undefined;
    } catch {
      continue;
    }
    if (spec && !spec.source && isUntouchedStarter(spec)) {
      await rm(join(dir, file), { force: true });
      removed.push(spec.name);
    }
  }
  return removed;
}

/** Create the workspace with a theme and a few starter components, unless it already exists. */
export async function initWorkspace(root: string): Promise<boolean> {
  try {
    await readFile(join(root, "theme.json"), "utf8");
    return false;
  } catch {
    // Not there yet: create it.
  }
  await saveTheme(root, {});
  for (const spec of STARTER_COMPONENTS) await saveComponent(root, spec);
  return true;
}

export interface ImportResult {
  scan: ProjectScan;
  theme: Theme;
  /** Stand-in specs from an older import that were removed. */
  removed: string[];
}

/**
 * Scan a project and write its design tokens into the workspace theme, so components designed
 * in Diatomic match the project. The project's own components aren't copied: the preview
 * renders them from source. Specs left by an older import (stand-ins with a `source`) are
 * removed, since the real components replace them.
 */
export async function importProject(projectRoot: string, root: string): Promise<ImportResult> {
  const scan = await scanProject(projectRoot);
  const theme = await saveTheme(root, scan.theme);
  const removed: string[] = [];
  const hasLive = hasLiveComponents(scan);
  const dir = join(root, "components");
  for (const file of await readdir(dir).catch(() => [] as string[])) {
    if (!file.endsWith(".json")) continue;
    let spec: ComponentSpec | undefined;
    try {
      spec = (await readJson(join(dir, file))) as ComponentSpec | undefined;
    } catch {
      continue; // Broken: leave it for the person to fix.
    }
    if (spec?.source || (hasLive && spec && isUntouchedStarter(spec))) {
      await rm(join(dir, file), { force: true });
      removed.push(spec.name);
    }
  }
  return { scan, theme, removed };
}

/**
 * Create the workspace if it doesn't exist: from the project's own tokens and components when
 * a scan finds any, otherwise with a default theme and starter components.
 */
export async function setupWorkspace(
  projectRoot: string,
  root: string,
): Promise<{ created: boolean; imported?: ImportResult }> {
  try {
    await readFile(join(root, "theme.json"), "utf8");
    const files = await readdir(join(root, "components")).catch(() => [] as string[]);
    if (
      files.some((f) => STARTER_FILES.has(f)) &&
      hasLiveComponents(await scanProject(projectRoot))
    )
      await pruneUntouchedStarters(root);
    return { created: false };
  } catch {
    // Not there yet.
  }
  const scan = await scanProject(projectRoot);
  const components = hasLiveComponents(scan);
  if (!components && Object.keys(scan.theme).length === 0) {
    await initWorkspace(root);
    return { created: true };
  }
  const imported = await importProject(projectRoot, root);
  // Nothing of the project's own to show: start with a few components to design from.
  if (!components) for (const spec of STARTER_COMPONENTS) await saveComponent(root, spec);
  return { created: true, imported };
}
