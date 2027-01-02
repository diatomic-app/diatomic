/**
 * What the live preview renders from the project's source: each component file's main
 * component (or its stories), the project's pages, the global stylesheet and the color tokens.
 * Vite does the rendering (see server.ts); this file only decides what there is to render.
 */

import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import type { ProjectPage } from "../context.js";
import type { ComponentExample, ExampleSet } from "../examples.js";
import { ADAPTERS, type Framework, frameworkDetector } from "../frameworks.js";
import type { FoundComponent, ProjectScan } from "../infer.js";
import { slugify } from "../spec.js";

export interface LiveBuild {
  components: LiveComponent[];
  /** The project's global CSS file, relative to the project, if one was found. */
  cssEntry?: string;
  /**
   * Every global stylesheet a frame loads, relative to the project, in order: the app shell's
   * and entry file's style imports, then cssEntry. A Vue shell's own unscoped style block is
   * written as "src/App.vue?vue&type=style&index=0&lang.scss".
   */
  styles: string[];
  /**
   * The file that wraps every frame in the app's providers, relative to the project:
   * diatomic/preview.tsx (Diatomic's own), else .storybook/preview.tsx (Storybook's). React only.
   */
  preview?: string;
  /** The project's own color tokens, as written, for the Library panel. */
  colors: { name: string; value: string; hex: string; file: string }[];
  /**
   * Changes when what's rendered changes (components, props, stories, CSS entry), not on every
   * edit: frames keep their address, and Vite updates them in place.
   */
  version: string;
}

/** A component the preview renders from the project's source. */
export interface LiveComponent {
  slug: string;
  name: string;
  /** Source file, relative to the project. */
  file: string;
  /** Its Storybook stories file, relative to the project, when it has one. */
  stories?: string;
  /** Variant props found in the source. */
  props: Record<string, string[]>;
  /** Other components exported from the same file, such as CardHeader next to Card. */
  parts: string[];
  /** Set for a page: its route, e.g. "/settings". Pages render whole, at desktop width. */
  route?: string;
  /** For a page: the router convention it was found by. */
  router?: ProjectPage["router"];
  /** For a page: the app layout or shell it can render inside, relative to the project. */
  shell?: string;
  /** Saved example data (diatomic/examples/) to render it with. */
  examples?: ComponentExample[];
  /** The framework that renders it. */
  framework: Framework;
  /** Changes when this component's metadata, examples, global styles or preview wrapper change. */
  version?: string;
  /** Why it can't be rendered, if it can't. */
  error?: string;
}

const STORY_EXT = [".stories.tsx", ".stories.jsx", ".stories.ts", ".stories.js"];

/**
 * The component each file is about (the export named like the file, else the first),
 * and the project's pages, each rendered whole from its default export.
 */
export function liveComponents(
  scan: ProjectScan,
  taken: Set<string> = new Set(),
  pages: (ProjectPage & { framework?: Framework })[] = [],
): LiveComponent[] {
  const pageFiles = new Set(pages.map((p) => p.file));
  const byFile = new Map<string, FoundComponent[]>();
  for (const c of scan.components) {
    if (!ADAPTERS[c.framework].live || pageFiles.has(c.file)) continue;
    byFile.set(c.file, [...(byFile.get(c.file) ?? []), c]);
  }
  const out: LiveComponent[] = [];
  for (const [file, found] of byFile) {
    const base = basename(file, extname(file)).replace(/[-_.]/g, "").toLowerCase();
    const primary =
      found.find((c) => c.name.toLowerCase() === base) ??
      (base === "index"
        ? found.find(
            (c) =>
              c.name.toLowerCase() === basename(dirname(file)).replace(/[-_]/g, "").toLowerCase(),
          )
        : undefined) ??
      // resizable.tsx exports ResizablePanelGroup, ResizablePanel and ResizableHandle.
      found.find((c) => /(PanelGroup|Root)$/.test(c.name)) ??
      found[0];
    if (!primary) continue;
    let slug = slugify(primary.name);
    while (taken.has(slug)) slug = `${slug}-app`;
    taken.add(slug);
    const stem = file.slice(0, -extname(file).length);
    const stories = STORY_EXT.map((ext) => stem + ext).find((s) => existsSync(join(scan.root, s)));
    out.push({
      slug,
      name: primary.name,
      framework: primary.framework,
      file,
      props: primary.props,
      parts: found.filter((c) => c !== primary).map((c) => c.name),
      ...(stories ? { stories } : {}),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  for (const page of pages) {
    if (!page.framework && !/\.(tsx|jsx)$/.test(page.file)) continue;
    const words = page.route
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase();
    let slug = `page-${words || "home"}`;
    while (taken.has(slug)) slug = `${slug}-2`;
    taken.add(slug);
    out.push({
      slug,
      name: page.route,
      framework: page.framework ?? "react",
      file: page.file,
      props: {},
      parts: [],
      route: page.route,
      router: page.router,
    });
  }
  return out;
}

const CSS_NAMES = ["globals.css", "global.css", "index.css", "app.css", "main.css", "styles.css"];
const CSS_DIRS = ["", "src", "app", "src/app", "styles", "src/styles", "app/styles"];

/** Files that load an app's global styles: its entry, root layout or shell component. */
const SHELLS = [
  "src/main.ts",
  "src/main.js",
  "src/main.tsx",
  "src/main.jsx",
  "src/index.ts",
  "src/index.js",
  "src/index.tsx",
  "src/index.jsx",
  "src/App.vue",
  "app.vue",
  "app/app.vue",
  "src/App.svelte",
  "src/routes/+layout.svelte",
  "app/layout.tsx",
  "app/layout.jsx",
  "src/app/layout.tsx",
  "src/app/layout.jsx",
  "pages/_app.tsx",
  "pages/_app.jsx",
  "src/pages/_app.tsx",
  "app/root.tsx",
  "src/root.tsx",
];
const STYLE_FILE = /\.(css|scss|sass|less|pcss|styl)$/;

/**
 * The stylesheets the app itself loads globally: style imports in its entry, root layout and
 * shell, and a Vue shell's unscoped <style> blocks, then the conventional cssEntry. Reads
 * source only.
 */
export async function globalStyles(project: string, cssEntry?: string): Promise<string[]> {
  const out: string[] = [];
  const add = (file: string) => {
    if (!out.includes(file)) out.push(file);
  };
  for (const shell of SHELLS) {
    const text = await readFile(join(project, shell), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    for (const m of text.matchAll(/^\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?["']([^"']+)["']/gm)) {
      const spec = m[1] as string;
      if (!STYLE_FILE.test(spec.split("?")[0] as string)) continue;
      // Relative and root-relative imports only; package styles come in with their components.
      if (spec.startsWith("."))
        add(
          relative(project, join(project, dirname(shell), spec))
            .split(sep)
            .join("/"),
        );
      else if (spec.startsWith("/")) add(spec.slice(1));
    }
    if (shell.endsWith(".vue")) {
      let index = 0;
      for (const m of text.matchAll(/<style\b([^>]*)>/g)) {
        const attrs = m[1] ?? "";
        if (!/\bscoped\b|\bmodule\b/.test(attrs)) {
          const lang = /\blang=["'](\w+)["']/.exec(attrs)?.[1] ?? "css";
          add(`${shell}?vue&type=style&index=${index}&lang.${lang}`);
        }
        index++;
      }
    }
  }
  if (cssEntry) add(cssEntry);
  return out;
}

/** The project's global stylesheet: the one that loads Tailwind, else a conventional name. */
export async function findCssEntry(scan: ProjectScan): Promise<string | undefined> {
  const candidates = new Set<string>();
  for (const t of scan.tokens) if (/\.(css|pcss)$/.test(t.file)) candidates.add(t.file);
  for (const dir of CSS_DIRS)
    for (const name of CSS_NAMES) {
      const rel = dir ? `${dir}/${name}` : name;
      if (existsSync(join(scan.root, rel))) candidates.add(rel);
    }
  let named: string | undefined;
  for (const rel of candidates) {
    const text = await readFile(join(scan.root, rel), "utf8").catch(() => "");
    if (/@import\s+["']tailwindcss|@tailwind\s+base/.test(text)) return rel;
    if (!named && CSS_NAMES.includes(basename(rel))) named = rel;
  }
  return named ?? [...candidates][0];
}

/**
 * The package a framework needs installed in the project before its components render, and the
 * oldest major version the preview supports.
 */
export const RUNTIME: Partial<
  Record<Framework, { name: string; major?: number; maxMajor?: number }>
> = {
  react: { name: "react-dom" },
  vue: { name: "vue", major: 3 },
  svelte: { name: "svelte", major: 5 },
  // Solid 2's Vite plugin is still a prerelease.
  solid: { name: "solid-js", major: 1, maxMajor: 1 },
  preact: { name: "preact", major: 10 },
};

const JSX_FRAMEWORKS: readonly Framework[] = ["react", "solid", "preact"];

/**
 * The one JSX framework a project's frames render with: the one most of its components use,
 * React first on a tie. Their compilers all claim .tsx files, so only one runs.
 */
export function jsxFrameworkOf(components: readonly { framework: Framework }[]): Framework {
  const count = (f: Framework) => components.filter((c) => c.framework === f).length;
  return JSX_FRAMEWORKS.reduce((best, f) => (count(f) > count(best) ? f : best), "react");
}

/** The app shell a page renders inside, by framework and router. */
const SHELL_FILES: { when: (f: Framework, router?: string) => boolean; files: string[] }[] = [
  { when: (_f, r) => r === "nuxt", files: ["app.vue", "app/app.vue"] },
  // File-based Vue pages without Nuxt (unplugin-vue-router) render in src/App.vue.
  { when: (f) => f === "vue", files: ["src/App.vue"] },
  {
    when: (_f, r) => r === "next-app",
    files: ["app/layout.tsx", "app/layout.jsx", "src/app/layout.tsx", "src/app/layout.jsx"],
  },
  {
    when: (_f, r) => r === "next-pages",
    files: ["pages/_app.tsx", "pages/_app.jsx", "src/pages/_app.tsx", "src/pages/_app.jsx"],
  },
  { when: (_f, r) => r === "sveltekit", files: ["src/routes/+layout.svelte"] },
];

/** The app layout or shell a page can render inside, if the project has one. */
export function shellFor(
  project: string,
  framework: Framework,
  router?: string,
): string | undefined {
  for (const rule of SHELL_FILES)
    if (rule.when(framework, router)) {
      const file = rule.files.find((f) => existsSync(join(project, f)));
      if (file) return file;
    }
  return undefined;
}

/**
 * The package.json of a package the project can import, found the way Node looks: in
 * node_modules folders from the project up. Not through require, which also looks in NODE_PATH
 * (set by pnpm for its scripts) and fails for packages that don't export package.json.
 */
function packageJsonOf(project: string, name: string): string | undefined {
  let dir = project;
  for (;;) {
    const file = join(dir, "node_modules", name, "package.json");
    if (existsSync(file)) return file;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** Whether a package is installed where the project can import it. */
export function installed(project: string, name: string): boolean {
  return packageJsonOf(project, name) !== undefined;
}

/** The major version of an installed package, if it can be read. */
export function installedMajor(project: string, name: string): number | undefined {
  try {
    const file = packageJsonOf(project, name);
    if (!file) return undefined;
    const version = (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version;
    const major = Number.parseInt(version ?? "", 10);
    return Number.isNaN(major) ? undefined : major;
  } catch {
    return undefined;
  }
}

/** Why a framework's components can't render in this project, if they can't. */
export function unsupported(project: string, framework: Framework): string | undefined {
  const need = RUNTIME[framework];
  if (!need) return undefined;
  const label = ADAPTERS[framework].label;
  if (!installed(project, need.name))
    return `${label} isn't installed in this project. Run your package manager's install first.`;
  const major = need.major ? installedMajor(project, need.name) : undefined;
  if (need.major && major !== undefined && major < need.major)
    return `The preview needs ${label} ${need.major} or newer; this project has ${label} ${major}.`;
  if (need.maxMajor && major !== undefined && major > need.maxMajor)
    return `The preview supports ${label} ${need.maxMajor} for now; this project has ${label} ${major}.`;
  return undefined;
}

/** What to render. Never throws: a component that can't render gets an error instead. */
export async function indexLive(
  scan: ProjectScan,
  options: { taken?: Set<string>; pages?: ProjectPage[]; examples?: ExampleSet[] } = {},
): Promise<LiveBuild> {
  const project = scan.root;
  // Pages render with their own framework, so only the live ones (a Solid route isn't React).
  const detector = frameworkDetector(project);
  const pages: (ProjectPage & { framework: Framework })[] = [];
  for (const page of options.pages ?? []) {
    const framework = await detector.forFile(join(project, page.file));
    if (framework && ADAPTERS[framework].live) pages.push({ ...page, framework });
  }
  const components = liveComponents(scan, new Set(options.taken), pages);
  for (const c of components) {
    const shell = c.route ? shellFor(project, c.framework, c.router) : undefined;
    if (shell) c.shell = shell;
    const set = options.examples?.find(
      (s) => s.file === c.file && (!s.component || s.component === c.name),
    );
    if (set?.examples.length) c.examples = set.examples;
  }
  const jsx = jsxFrameworkOf(components);
  for (const c of components) {
    const why =
      unsupported(project, c.framework) ??
      (JSX_FRAMEWORKS.includes(c.framework) && c.framework !== jsx
        ? `The preview renders one JSX framework per project, ${ADAPTERS[jsx].label} here, so this ${ADAPTERS[c.framework].label} component isn't rendered.`
        : undefined);
    if (why) c.error = why;
  }
  const seen = new Set<string>();
  const colors: LiveBuild["colors"] = [];
  for (const t of scan.tokens) {
    if (t.kind !== "color" || typeof t.resolved !== "string" || seen.has(t.name)) continue;
    seen.add(t.name);
    colors.push({ name: t.name, value: t.value, hex: t.resolved, file: t.file });
  }
  const cssEntry = await findCssEntry(scan);
  const styles = await globalStyles(project, cssEntry);
  const preview = jsx === "react" ? previewFile(project) : undefined;
  for (const c of components) {
    c.version = hash(
      JSON.stringify([
        c.slug,
        c.file,
        c.stories,
        c.props,
        c.error,
        c.shell,
        c.examples,
        styles,
        preview,
      ]),
    );
  }
  const version = hash(JSON.stringify([components.map((c) => c.version), styles, preview]));
  return {
    components,
    colors,
    ...(cssEntry ? { cssEntry } : {}),
    styles,
    ...(preview ? { preview } : {}),
    version,
  };
}

/** Where a project's frame wrapper can live, in the order they're looked for. */
export const PREVIEW_FILES = ["diatomic", ".storybook"].flatMap((dir) =>
  ["tsx", "jsx", "ts", "js"].map((ext) => `${dir}/preview.${ext}`),
);

/** The project's frame wrapper, if it has one (see LiveBuild.preview). */
export function previewFile(project: string): string | undefined {
  return PREVIEW_FILES.find((f) => existsSync(join(project, f)));
}

/** A short, stable hash (FNV-1a), for frame addresses and cache folders. */
export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
