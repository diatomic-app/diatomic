/**
 * Live rendering: bundle the project's own React components with esbuild, and its global CSS
 * with the project's own PostCSS setup (Tailwind included), so the preview shows the real
 * components with the real styles, not stand-ins.
 *
 * This runs project code: esbuild reads the source, PostCSS plugins run in Node, and the
 * components run in a sandboxed frame in the browser.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import type { ProjectPage } from "../context.js";
import { ADAPTERS, frameworkDetector } from "../frameworks.js";
import type { FoundComponent, ProjectScan } from "../infer.js";
import { slugify } from "../spec.js";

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
  /** Why it couldn't be bundled, if it couldn't. */
  error?: string;
}

export interface LiveBuild {
  components: LiveComponent[];
  /** Bundled files by name, served under /live/. */
  assets: Map<string, { type: string; body: string | Uint8Array }>;
  /** The project's global CSS file, relative to the project, if one was found. */
  cssEntry?: string;
  /** Set when the global CSS couldn't be built. Components still render, unstyled. */
  cssError?: string;
  /** The project's own color tokens, as written, for the Library panel. */
  colors: { name: string; value: string; hex: string; file: string }[];
  builtAt: number;
}

const STORY_EXT = [".stories.tsx", ".stories.jsx", ".stories.ts", ".stories.js"];

/**
 * The component each React file is about (the export named like the file, else the first),
 * and the project's pages, each rendered whole from its default export.
 */
export function liveComponents(
  scan: ProjectScan,
  taken: Set<string> = new Set(),
  pages: ProjectPage[] = [],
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
      file,
      props: primary.props,
      parts: found.filter((c) => c !== primary).map((c) => c.name),
      ...(stories ? { stories } : {}),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  for (const page of pages) {
    if (!/\.(tsx|jsx)$/.test(page.file)) continue;
    const words = page.route
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase();
    let slug = `page-${words || "home"}`;
    while (taken.has(slug)) slug = `${slug}-2`;
    taken.add(slug);
    out.push({ slug, name: page.route, file: page.file, props: {}, parts: [], route: page.route });
  }
  return out;
}

/** Where the compiled runtime is: next to this file once built, or the .ts source in tests. */
function runtimePath(): string {
  const js = fileURLToPath(new URL("./runtime.js", import.meta.url));
  return existsSync(js) ? js : fileURLToPath(new URL("./runtime.ts", import.meta.url));
}

function humanize(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ");
  return words.map((w, i) => (i === 0 ? w : w.toLowerCase())).join(" ");
}

function entrySource(project: string, c: LiveComponent): string {
  const runtime = JSON.stringify(runtimePath());
  const target = JSON.stringify(join(project, c.stories ?? c.file));
  const config = JSON.stringify(
    c.route
      ? { name: "default", props: {}, label: c.route, page: true }
      : { name: c.name, props: c.props, label: humanize(c.name) },
  );
  return [
    'import * as React from "react";',
    'import * as ReactDOM from "react-dom/client";',
    `import { mount } from ${runtime};`,
    `import * as target from ${target};`,
    `mount(React, ReactDOM, { ...${config}, ${c.stories ? "stories" : "module"}: target });`,
  ].join("\n");
}

const LOADERS: Record<string, esbuild.Loader> = {
  ".png": "dataurl",
  ".jpg": "dataurl",
  ".jpeg": "dataurl",
  ".gif": "dataurl",
  ".webp": "dataurl",
  ".svg": "dataurl",
  ".woff": "dataurl",
  ".woff2": "dataurl",
};

async function bundle(project: string, components: LiveComponent[]) {
  const entries = Object.fromEntries(components.map((c) => [c.slug, `diatomic-entry:${c.slug}`]));
  const bySlug = new Map(components.map((c) => [c.slug, c]));
  return esbuild.build({
    entryPoints: entries,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    outdir: "/live",
    write: false,
    metafile: true,
    logLevel: "silent",
    jsx: "automatic",
    loader: LOADERS,
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: "globalThis.process ??= { env: { NODE_ENV: 'development' } };" },
    absWorkingDir: project,
    plugins: [
      {
        name: "diatomic-entries",
        setup(build) {
          build.onResolve({ filter: /^diatomic-entry:/ }, (args) => ({
            path: args.path.slice("diatomic-entry:".length),
            namespace: "diatomic-entry",
          }));
          build.onLoad({ filter: /.*/, namespace: "diatomic-entry" }, (args) => ({
            contents: entrySource(project, bySlug.get(args.path) as LiveComponent),
            loader: "tsx",
            resolveDir: project,
          }));
        },
      },
    ],
  });
}

function errorText(error: unknown): string {
  const errors = (error as { errors?: esbuild.Message[] }).errors;
  if (errors?.length)
    return errors
      .slice(0, 3)
      .map((e) => (e.location ? `${e.location.file}:${e.location.line}: ${e.text}` : e.text))
      .join("\n");
  return (error as Error).message ?? String(error);
}

/** Bundle every component. One that won't bundle gets an error and the rest still render. */
async function bundleAll(project: string, components: LiveComponent[]) {
  if (components.length === 0) return undefined;
  try {
    return await bundle(project, components);
  } catch {
    // Find the ones that fail on their own, then bundle the others together.
    const results = await Promise.all(
      components.map(async (c) => {
        try {
          await bundle(project, [c]);
          return true;
        } catch (error) {
          c.error = errorText(error);
          return false;
        }
      }),
    );
    const ok = components.filter((_, i) => results[i]);
    return ok.length ? bundle(project, ok).catch(() => undefined) : undefined;
  }
}

// ---- CSS -------------------------------------------------------------------------------------

const CSS_NAMES = ["globals.css", "global.css", "index.css", "app.css", "main.css", "styles.css"];
const CSS_DIRS = ["", "src", "app", "src/app", "styles", "src/styles", "app/styles"];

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

const POSTCSS_CONFIGS = [
  "postcss.config.mjs",
  "postcss.config.js",
  "postcss.config.cjs",
  ".postcssrc.json",
  ".postcssrc",
];

async function importFrom(require: NodeJS.Require, name: string): Promise<unknown> {
  const mod = await import(pathToFileURL(require.resolve(name)).href);
  return (mod as { default?: unknown }).default ?? mod;
}

/** The project's PostCSS plugins, loaded from the project's own node_modules. */
async function postcssPlugins(project: string, require: NodeJS.Require): Promise<unknown[]> {
  const file = POSTCSS_CONFIGS.map((f) => join(project, f)).find((f) => existsSync(f));
  if (!file) return [];
  const config = (
    file.endsWith(".json") || file.endsWith(".postcssrc")
      ? JSON.parse(await readFile(file, "utf8"))
      : await importFrom(require, file)
  ) as { plugins?: unknown };
  const resolved = typeof config === "function" ? (config as () => typeof config)() : config;
  const plugins = resolved?.plugins ?? [];
  const load = async (name: string, options: unknown) => {
    const plugin = (await importFrom(require, name)) as (o?: unknown) => unknown;
    // Tailwind finds class names relative to `base`, which defaults to the current folder.
    let opts = options === true ? undefined : options;
    if (name === "@tailwindcss/postcss") {
      const given = opts && typeof opts === "object" ? (opts as Record<string, unknown>) : {};
      opts = { base: project, ...given };
    }
    return typeof plugin === "function" ? plugin(opts) : plugin;
  };
  if (Array.isArray(plugins)) {
    return Promise.all(
      plugins.map((p) =>
        typeof p === "string"
          ? load(p, undefined)
          : Array.isArray(p)
            ? load(p[0] as string, p[1])
            : p,
      ),
    );
  }
  return Promise.all(
    Object.entries(plugins as Record<string, unknown>)
      .filter(([, options]) => options !== false)
      .map(([name, options]) => load(name, options)),
  );
}

/** Build the global CSS the way the project's own build would. */
async function buildCss(project: string, entry: string): Promise<string> {
  const path = join(project, entry);
  const require = createRequire(join(project, "package.json"));
  const plugins = await postcssPlugins(project, require);
  if (plugins.length > 0) {
    const postcss = (await importFrom(require, "postcss")) as (p: unknown[]) => {
      process(css: string, o: { from: string }): Promise<{ css: string }>;
    };
    const result = await postcss(plugins).process(await readFile(path, "utf8"), { from: path });
    return result.css;
  }
  // Plain CSS: esbuild follows its @imports.
  const out = await esbuild.build({
    entryPoints: [path],
    bundle: true,
    write: false,
    logLevel: "silent",
    loader: LOADERS,
    absWorkingDir: project,
  });
  return out.outputFiles?.[0]?.text ?? "";
}

// ---- Build -----------------------------------------------------------------------------------

/** Bundle the components and CSS. Never throws: problems land on the components or cssError. */
export async function buildLive(
  scan: ProjectScan,
  options: { taken?: Set<string>; pages?: ProjectPage[] } = {},
): Promise<LiveBuild> {
  const project = scan.root;
  // Pages render with their own framework, so only the live ones (a Solid route isn't React).
  const detector = frameworkDetector(project);
  const pages: ProjectPage[] = [];
  for (const page of options.pages ?? []) {
    const framework = await detector.forFile(join(project, page.file));
    if (framework && ADAPTERS[framework].live) pages.push(page);
  }
  const components = liveComponents(scan, new Set(options.taken), pages);
  const assets: LiveBuild["assets"] = new Map();
  const seen = new Set<string>();
  const colors: LiveBuild["colors"] = [];
  for (const t of scan.tokens) {
    if (t.kind !== "color" || typeof t.resolved !== "string" || seen.has(t.name)) continue;
    seen.add(t.name);
    colors.push({ name: t.name, value: t.value, hex: t.resolved, file: t.file });
  }
  const result: LiveBuild = { components, assets, colors, builtAt: Date.now() };

  const hasReact = existsSync(join(project, "node_modules", "react"));
  if (components.length > 0 && !hasReact) {
    for (const c of components)
      c.error = "React isn't installed in this project. Run your package manager's install first.";
  } else {
    const built = await bundleAll(
      project,
      components.filter((c) => !c.error),
    );
    if (built) {
      for (const file of built.outputFiles ?? []) {
        const name = relative("/live", file.path).split(sep).join("/");
        assets.set(name, {
          type: name.endsWith(".css") ? "text/css" : "text/javascript",
          body: file.contents,
        });
      }
      const outputs = built.metafile?.outputs ?? {};
      for (const c of components) {
        if (c.error) continue;
        if (!assets.has(`${c.slug}.js`)) c.error = "Couldn't bundle this component.";
        const css = outputs[`/live/${c.slug}.js`]?.cssBundle;
        if (css) (c as LiveComponent & { css?: string }).css = relative("/live", css);
      }
    }
  }

  const cssEntry = await findCssEntry(scan);
  if (cssEntry) {
    result.cssEntry = cssEntry;
    try {
      assets.set("app.css", { type: "text/css", body: await buildCss(project, cssEntry) });
    } catch (error) {
      result.cssError = `${cssEntry}: ${(error as Error).message}`;
    }
  }
  return result;
}

/** The page inside a live frame: the project's CSS, the component's bundle, nothing else. */
export function liveFrameHtml(build: LiveBuild, slug: string): string | undefined {
  const c = build.components.find((x) => x.slug === slug);
  if (!c || c.error) return undefined;
  const css = (c as LiveComponent & { css?: string }).css;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
${build.assets.has("app.css") ? '<link rel="stylesheet" href="/live/app.css">' : ""}
${css ? `<link rel="stylesheet" href="/live/${css}">` : ""}
<style>
html,body{margin:0}
.dt-grid{display:flex;flex-wrap:wrap;gap:24px 28px;padding:24px;align-items:flex-start;width:max-content;max-width:1100px;box-sizing:border-box}
.dt-example{margin:0;display:flex;flex-direction:column;gap:8px;align-items:flex-start;max-width:100%}
.dt-example figcaption{font:11px/1.3 ui-sans-serif,system-ui,sans-serif;opacity:.55}
.dt-page{width:1280px;min-height:200px}
.dt-error{margin:0;color:#b42318;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;max-width:440px}
</style></head><body><div id="root"></div>
<script type="module" src="/live/${c.slug}.js"></script></body></html>`;
}
