/**
 * A Diatomic workspace on disk: a `diatomic/` folder in the project with `theme.json` and one
 * JSON spec per component in `components/`. Plain files, so people and agents can edit them,
 * and git can review them.
 */

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkComponent, type Finding } from "./a11y.js";
import { type ProjectScan, scanProject } from "./infer.js";
import { type ComponentSpec, type NormalizedSpec, normalizeSpec, slugify } from "./spec.js";
import { DEFAULT_THEME, resolveTheme, type Theme, type Tokens, tokensFor } from "./theme.js";

export const WORKSPACE_DIR = "diatomic";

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
  tokens: Tokens;
  components: LoadedComponent[];
  layout: Layout;
  comments: Comment[];
}

/** A comment pinned to a component frame on the canvas. Saved in diatomic/comments.json. */
export interface Comment {
  id: string;
  /** The component it's pinned to. */
  slug: string;
  /** Pin position inside the frame, in frame pixels. */
  x: number;
  y: number;
  text: string;
  author: string;
  createdAt: string;
  resolved: boolean;
  replies: { author: string; text: string; createdAt: string }[];
}

const MAX_COMMENT = 4000;

export async function loadComments(root: string): Promise<Comment[]> {
  try {
    const raw = JSON.parse(await readFile(join(root, "comments.json"), "utf8"));
    return Array.isArray(raw)
      ? (raw.filter((c) => c && typeof c.id === "string") as Comment[])
      : [];
  } catch {
    return [];
  }
}

async function writeComments(root: string, comments: Comment[]): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "comments.json"), `${JSON.stringify(comments, null, 2)}\n`, "utf8");
}

function commentText(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new Error("A comment needs text");
  return text.trim().slice(0, MAX_COMMENT);
}

export async function addComment(
  root: string,
  input: { slug: unknown; x?: unknown; y?: unknown; text: unknown; author?: string },
): Promise<Comment> {
  if (typeof input.slug !== "string" || !/^[a-z0-9-]{1,60}$/.test(input.slug))
    throw new Error("slug must name a component");
  const coord = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1e5, Math.round(v))) : 0;
  const comments = await loadComments(root);
  const comment: Comment = {
    id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    slug: input.slug,
    x: coord(input.x),
    y: coord(input.y),
    text: commentText(input.text),
    author: input.author ?? "you",
    createdAt: new Date().toISOString(),
    resolved: false,
    replies: [],
  };
  comments.push(comment);
  await writeComments(root, comments);
  return comment;
}

/** Reply to a comment and/or resolve or reopen it. */
export async function updateComment(
  root: string,
  id: string,
  change: { reply?: unknown; resolved?: unknown; author?: string },
): Promise<Comment> {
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
}

/** How frames sit on the preview canvas. Saved in diatomic/layout.json. */
export interface Layout {
  /** Where frames without a saved position go. */
  arrange: "grid" | "row" | "column";
  /** Frame positions on the canvas, by component slug, in canvas pixels. */
  frames: Record<string, { x: number; y: number }>;
  /** Components whose frame shows every state instead of live, clickable components. */
  expanded: string[];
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
  const expanded = Array.isArray(raw.expanded)
    ? [...new Set(raw.expanded.filter((x) => typeof x === "string" && /^[a-z0-9-]{1,60}$/.test(x)))]
    : [];
  return { arrange, frames, expanded };
}

export async function loadLayout(root: string): Promise<Layout> {
  try {
    return normalizeLayout(JSON.parse(await readFile(join(root, "layout.json"), "utf8")));
  } catch {
    return normalizeLayout({});
  }
}

export async function saveLayout(root: string, input: unknown): Promise<Layout> {
  const layout = normalizeLayout(input);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "layout.json"), `${JSON.stringify(layout, null, 2)}\n`, "utf8");
  return layout;
}

export function workspaceRoot(cwd: string): string {
  return join(cwd, WORKSPACE_DIR);
}

export async function loadWorkspace(root: string): Promise<Workspace> {
  let theme = resolveTheme();
  let themeError: string | undefined;
  try {
    theme = resolveTheme(JSON.parse(await readFile(join(root, "theme.json"), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      themeError = `theme.json: ${(error as Error).message}`;
  }
  const tokens = tokensFor(theme);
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
      components.push({ file, spec, findings: checkComponent(spec, tokens) });
    } catch (error) {
      components.push({ file, error: (error as Error).message, findings: [] });
    }
  }
  const layout = await loadLayout(root);
  const comments = await loadComments(root);
  return {
    root,
    theme,
    tokens,
    components,
    layout,
    comments,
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
  await writeFile(path, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  return { spec, path };
}

export async function saveTheme(root: string, partial: Partial<Theme>): Promise<Theme> {
  let current: Partial<Theme> = {};
  try {
    current = JSON.parse(await readFile(join(root, "theme.json"), "utf8"));
  } catch {
    current = {};
  }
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
  await writeFile(join(root, "theme.json"), `${JSON.stringify(theme, null, 2)}\n`, "utf8");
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
  /** Files written under components/. */
  saved: string[];
  /** Components left alone because a spec with that name exists and wasn't imported before. */
  kept: string[];
}

/**
 * Scan a project and write what maps onto Diatomic into the workspace: the inferred theme
 * fields and a spec per previewable component. Specs the user or agent wrote by hand are kept
 * unless overwrite is set; specs from an earlier import are refreshed.
 */
export async function importProject(
  projectRoot: string,
  root: string,
  options: { overwrite?: boolean } = {},
): Promise<ImportResult> {
  const scan = await scanProject(projectRoot);
  const theme = await saveTheme(root, scan.theme);
  const saved: string[] = [];
  const kept: string[] = [];
  for (const component of scan.components) {
    if (!component.spec) continue;
    const path = join(root, "components", `${slugify(component.spec.name)}.json`);
    if (!options.overwrite) {
      try {
        const existing = JSON.parse(await readFile(path, "utf8")) as ComponentSpec;
        if (!existing.source) {
          kept.push(component.spec.name);
          continue;
        }
      } catch {
        // No spec yet.
      }
    }
    saved.push((await saveComponent(root, component.spec)).path);
  }
  return { scan, theme, saved, kept };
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
    return { created: false };
  } catch {
    // Not there yet.
  }
  const scan = await scanProject(projectRoot);
  const found = scan.components.some((c) => c.spec) || Object.keys(scan.theme).length > 0;
  if (!found) {
    await initWorkspace(root);
    return { created: true };
  }
  const imported = await importProject(projectRoot, root);
  if (imported.saved.length === 0) {
    for (const spec of STARTER_COMPONENTS) await saveComponent(root, spec);
  }
  return { created: true, imported };
}
