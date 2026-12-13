/**
 * A Diatomic workspace on disk: a `diatomic/` folder in the project with `theme.json` and one
 * JSON spec per component in `components/`. Plain files, so people and agents can edit them,
 * and git can review them.
 */

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkComponent, type Finding } from "./a11y.js";
import { type ComponentSpec, type NormalizedSpec, normalizeSpec } from "./spec.js";
import { resolveTheme, type Theme, type Tokens, tokensFor } from "./theme.js";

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
  return { root, theme, tokens, components, ...(themeError ? { themeError } : {}) };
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
  const theme = resolveTheme({ ...current, ...partial });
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
