/**
 * The live frames' server: Vite, rooted at the project, on its own local port. Frames load from
 * this origin, so they're isolated from the preview page and its write API, and Vite keeps its
 * default CORS and host checks: other websites can't read the project's source through it.
 *
 * It runs project code: Vite compiles the source, the project's PostCSS plugins run in Node,
 * and the components run in the frames.
 */

import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Alias,
  createLogger,
  createServer as createVite,
  type Logger,
  type Plugin,
  type ViteDevServer,
} from "vite";
import type { Framework } from "../frameworks.js";
import { LIVE_ADAPTERS, type LiveAdapter, type ProjectInfo } from "./adapters.js";
import {
  hash,
  installed,
  jsxFrameworkOf,
  type LiveBuild,
  type LiveComponent,
  unsupported,
} from "./build.js";
import { projectViteExtras } from "./project-config.js";
import { stubPlugin } from "./stubs.js";

export interface LiveServer {
  /** e.g. "http://127.0.0.1:53211". Frames are at `${origin}/__diatomic/frame/<slug>`. */
  origin: string;
  vite: ViteDevServer;
  close(): Promise<void>;
}

const HERE = dirname(fileURLToPath(import.meta.url));

/** A Diatomic module that runs in frames: compiled .js once built, the .ts source in tests. */
function frameModule(name: string): string {
  const js = join(HERE, `${name}.js`);
  return existsSync(js) ? js : join(HERE, `${name}.ts`);
}

/** The URL Vite serves a project file at. */
function urlOf(project: string, file: string): string {
  return `/${relative(project, resolve(project, file)).split(sep).join("/")}`;
}

function humanize(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ");
  return words.map((w, i) => (i === 0 ? w : w.toLowerCase())).join(" ");
}

// Pages keep the browser's default body margin, as in the app (unless the app's CSS resets it).
// A page shown alone, without the app layout that would space it, gets the same inset as a
// component frame, so its content doesn't touch the frame's edge.
// A component's frame starts at the window's top left corner, whatever the app's own page does
// (Vite's starter centres #root).
export const FRAME_STYLE = `html,body:not(.dt-page-body){margin:0}
html body:not(.dt-page-body){display:block;margin:0;padding:0}html body:not(.dt-page-body)>#root{max-width:none;margin:0;padding:0}
.dt-page-alone .dt-page{padding:24px;box-sizing:border-box}
.dt-grid{display:flex;flex-wrap:wrap;gap:24px 28px;padding:24px;align-items:flex-start;width:max-content;max-width:1100px;box-sizing:border-box}
html[data-device="tablet"] .dt-grid,html[data-device="mobile"] .dt-grid{width:100%;max-width:100%}
.dt-example{margin:0;display:flex;flex-direction:column;gap:8px;align-items:flex-start;max-width:100%}
.dt-example figcaption{font:11px/1.3 ui-sans-serif,system-ui,sans-serif;opacity:.55}
[data-dt-gap]{margin-top:16px!important}
.dt-page{width:var(--dt-page-w,1280px);min-height:var(--dt-page-h,800px)}
.dt-error{margin:0;padding:12px;color:#b42318;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;max-width:440px}`;

const ENTRY = "/@diatomic/entry/";

/** A frame that only shows an error, for when the frame page itself can't be made. */
function errorPage(message: string): string {
  const text = message.replace(/[&<>]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const report = JSON.stringify({
    type: "diatomic:frame",
    height: 120,
    width: 440,
    findings: [],
    errors: [message.slice(0, 1200)],
  }).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${FRAME_STYLE}</style></head><body><div id="root"><pre class="dt-error">${text}</pre></div><script>parent.postMessage(${report}, "*")</script></body></html>`;
}

/**
 * The module that mounts a component in a frame. `usage` is the URL of a module whose default
 * export renders in its place, with the same styles and providers.
 */
export function entryFor(
  info: ProjectInfo,
  c: LiveComponent,
  build: LiveBuild,
  inShell = false,
  usage?: string,
): string | undefined {
  const project = info.root;
  const adapter = LIVE_ADAPTERS[c.framework];
  if (!adapter || c.error) return undefined;
  return adapter.entry({
    project: info,
    module: (name) => frameModule(name),
    target: usage ?? urlOf(project, c.stories ?? c.file),
    stories: Boolean(c.stories),
    ...(inShell && c.shell ? { shell: urlOf(project, c.shell) } : {}),
    ...(build.preview && c.framework === "react" ? { preview: urlOf(project, build.preview) } : {}),
    ...(c.examples?.[0]?.route ? { route: { ...c.examples[0].route } } : {}),
    config: {
      ...(c.route
        ? { name: "default", props: {}, label: c.route, page: true, router: c.router }
        : { name: c.name, props: c.props, label: humanize(c.name) }),
      ...(c.examples ? { examples: c.examples } : {}),
    },
    css: build.styles.map((s) => {
      const [file, query] = s.split("?");
      return urlOf(project, file as string) + (query ? `?${query}` : "");
    }),
  });
}

/** Vite's errors, kept for a few seconds so a frame can ask why its module didn't load. */
function errorLog(): { logger: Logger; recent(): string[] } {
  const logger = createLogger("silent");
  let entries: { at: number; text: string }[] = [];
  logger.error = (msg, opts) => {
    const text = opts?.error?.message ?? msg;
    entries = [...entries.filter((e) => Date.now() - e.at < 10_000), { at: Date.now(), text }];
  };
  return {
    logger,
    recent: () => entries.filter((e) => Date.now() - e.at < 10_000).map((e) => e.text),
  };
}

/** Serves the frame pages and their entry modules, from the latest index of the project. */
function framesPlugin(
  info: ProjectInfo,
  index: () => Promise<LiveBuild>,
  errors: () => string[],
): Plugin {
  return {
    name: "diatomic:frames",
    resolveId(id) {
      return id.startsWith(ENTRY) ? `\0${id}` : undefined;
    },
    async load(id) {
      if (!id.startsWith(`\0${ENTRY}`)) return undefined;
      const [slug, query = ""] = id.slice(ENTRY.length + 1).split("?");
      // The entry's address carries the index version, so a changed index is a fresh module.
      const inShell = new URLSearchParams(query).has("shell");
      const build = await index();
      const c = build.components.find((x) => x.slug === slug);
      return (
        (c && entryFor(info, c, build, inShell)) ??
        `throw new Error(${JSON.stringify(`No frame ${slug}`)});`
      );
    },
    configureServer(server) {
      // Why a module didn't load: its own compile error, else Vite's latest errors (a module it
      // imports may be the one that failed).
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/__diatomic/error?")) return next();
        const url = new URL(req.url, "http://x").searchParams.get("url") ?? "";
        let text = "";
        try {
          if (url.startsWith("/")) await server.transformRequest(url);
        } catch (error) {
          text = (error as Error).message;
        }
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end((text || errors().at(-1) || "").slice(0, 4000));
      });
      server.middlewares.use(async (req, res, next) => {
        const m = /^\/__diatomic\/frame\/([a-z0-9-]+)(?:\?.*)?$/.exec(req.url ?? "");
        if (!m) return next();
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        try {
          const build = await index();
          const c = build.components.find((x) => x.slug === m[1]);
          if (!c || c.error) {
            res.statusCode = 404;
            res.end("Not found");
            return;
          }
          // ?shell=1: render the page inside the app's layout (the canvas's "Show in app layout").
          const shell = /[?&]shell=1\b/.test(req.url ?? "") && c.shell ? "&shell" : "";
          const body = c.route ? ` class="dt-page-body${shell ? "" : " dt-page-alone"}"` : "";
          const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body${body}><div id="root"></div><script type="module" src="${ENTRY}${c.slug}?v=${c.version ?? build.version}${shell}"></script></body></html>`;
          // The frame's own style goes in after Vite, so it never runs the project's PostCSS.
          const out = await server.transformIndexHtml(req.url ?? "/", html);
          res.end(out.replace("</head>", `<style>${FRAME_STYLE}</style></head>`));
        } catch (error) {
          // Never take the server down: show the error in the frame.
          res.statusCode = 500;
          res.end(errorPage((error as Error).message));
        }
      });
    },
  };
}

/** Strip comments and trailing commas from tsconfig-style JSON. */
function looseJson(text: string): unknown {
  const clean = text
    .replace(
      /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
      (_m, str: string | undefined) => str ?? "",
    )
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(clean);
}

/** Read a tsconfig/jsconfig file, following local `extends` chains (max depth 5). */
async function loadTsconfig(
  file: string,
  depth = 0,
): Promise<{ baseDir: string; baseUrl?: string; paths?: Record<string, string[]> } | undefined> {
  if (depth > 5) return undefined;
  let config: {
    extends?: string | string[];
    compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
  };
  try {
    config = looseJson(await readFile(file, "utf8")) as typeof config;
  } catch {
    return undefined;
  }
  const dir = dirname(file);
  let merged: { baseDir: string; baseUrl?: string; paths: Record<string, string[]> } = {
    baseDir: dir,
    paths: {},
  };
  const exts = Array.isArray(config.extends)
    ? config.extends
    : typeof config.extends === "string"
      ? [config.extends]
      : [];
  for (const ext of exts) {
    if (!ext.startsWith(".")) continue;
    const base = resolve(dir, ext);
    const parent =
      (await loadTsconfig(base, depth + 1)) ??
      (await loadTsconfig(`${base}.json`, depth + 1)) ??
      (await loadTsconfig(join(base, "tsconfig.json"), depth + 1));
    if (parent) {
      merged = {
        baseDir: parent.baseUrl ? resolve(parent.baseDir, parent.baseUrl) : merged.baseDir,
        ...(parent.baseUrl ? { baseUrl: parent.baseUrl } : {}),
        paths: { ...merged.paths, ...(parent.paths ?? {}) },
      };
    }
  }
  const options = config.compilerOptions ?? {};
  return {
    baseDir: options.baseUrl ? resolve(dir, options.baseUrl) : merged.baseDir,
    ...((options.baseUrl ?? merged.baseUrl) ? { baseUrl: options.baseUrl ?? merged.baseUrl } : {}),
    paths: options.paths ?? merged.paths,
  };
}

/** Path aliases from tsconfig.json or jsconfig.json `paths`, such as "@/*" → "./src/*". */
export async function tsconfigAliases(project: string): Promise<Alias[]> {
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const config = await loadTsconfig(join(project, name));
    if (!config) continue;
    const base = config.baseDir;
    const aliases: Alias[] = [];
    for (const [key, targets] of Object.entries(config.paths ?? {})) {
      const target = targets?.[0];
      if (typeof target !== "string") continue;
      // Type-only path overrides (e.g. "react": ["./node_modules/@types/react"]) have no runtime JS.
      if (/(?:^|\/)node_modules\/@types(?:\/|$)/.test(target.replace(/\\/g, "/"))) continue;
      if (key.endsWith("/*") && target.endsWith("*")) {
        const prefix = key.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        aliases.push({
          find: new RegExp(`^${prefix}(.*)$`),
          replacement: `${resolve(base, target.slice(0, -1))}/$1`,
        });
      } else if (!key.includes("*"))
        aliases.push({ find: key, replacement: resolve(base, target) });
    }
    return aliases;
  }
  return [];
}

/** Dependency names in the project's package.json. */
async function dependencies(project: string): Promise<Set<string>> {
  try {
    const pkg = JSON.parse(await readFile(join(project, "package.json"), "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >;
    return new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]);
  } catch {
    return new Set();
  }
}

/**
 * How a project's source compiles, for the live server and for bundles: its framework's plugins,
 * the CSS plugins and aliases from its own vite.config, and stand-ins for app-only modules.
 */
export async function projectSetup(project: string, index: LiveBuild) {
  const info: ProjectInfo = { root: project, deps: await dependencies(project) };
  // Only the frameworks the project has: a framework's plugin may need its compiler installed.
  const jsx = jsxFrameworkOf(index.components);
  const adapters = (Object.entries(LIVE_ADAPTERS) as [Framework, LiveAdapter][])
    .filter(([framework, a]) => !a.jsx || framework === jsx)
    .filter(([framework, a]) => !a.needsFramework || !unsupported(project, framework))
    .map(([, a]) => a);
  const plugins = (await Promise.all(adapters.map((a) => a.plugins()))).flat();
  // CSS and asset plugins and aliases from the project's own vite.config (Tailwind v4's plugin).
  const extras = await projectViteExtras(project);
  return {
    info,
    adapters,
    plugins: [stubPlugin(info.deps), ...extras.plugins, ...plugins],
    define: extras.define,
    resolve: {
      // Always include "browser" so packages with browser-specific entrypoints (such as
      // svelte/internal/init-operations in Svelte 5.61+) resolve to their client implementation
      // rather than falling back to the server no-op "default" export.
      conditions: ["browser", "module", "development", "import", "default"],
      // One copy of each framework, even when a library brings its own.
      dedupe: adapters.flatMap((a) => a.dedupe ?? []),
      alias: [
        ...adapters.flatMap((a) => a.aliases?.(info) ?? []),
        ...extras.aliases,
        ...(await tsconfigAliases(project)),
      ],
    },
  };
}

/** Start Vite for the project's frames. `index` gives what to render. */
export async function startLiveServer(options: {
  project: string;
  host: string;
  index: () => Promise<LiveBuild>;
}): Promise<LiveServer> {
  const { project, host } = options;
  const http = createHttpServer();
  await new Promise<void>((done, fail) => {
    http.once("error", fail);
    http.listen(0, host, () => done());
  });
  const port = (http.address() as AddressInfo).port;
  const origin = `http://${host.includes(":") ? `[${host}]` : host}:${port}`;

  const first = await options.index();
  const { info, adapters, plugins, define, resolve } = await projectSetup(project, first);
  // Each project gets its own cache, outside the project, so nothing is written there.
  const cacheDir = join(tmpdir(), "diatomic-vite", hash(project));

  const log = errorLog();
  let vite: ViteDevServer;
  try {
    vite = await createVite({
      root: project,
      // The project's own vite.config is for the whole app (SvelteKit, Nuxt): not loaded.
      configFile: false,
      appType: "custom",
      customLogger: log.logger,
      clearScreen: false,
      cacheDir,
      plugins: [framesPlugin(info, options.index, log.recent), ...plugins],
      define,
      resolve,
      optimizeDeps: {
        // Crawl only the files the canvas shows (and their stories), so every library they
        // import is pre-bundled before the first frame loads. A library found later makes Vite
        // bundle again, and frames already open would keep the old copy of React next to a new
        // one ("Cannot read properties of null (reading 'useContext')").
        // Crawl up to 40 components (and their stories) before the first frame loads so large
        // repos don't stall cold start on hundreds of unopened frames.
        entries: (first.components.length > 40
          ? first.components.slice(0, 40)
          : first.components
        ).flatMap((c) => [c.file, ...(c.stories ? [c.stories] : [])]),
        include: [
          ...adapters.flatMap((a) => [...a.optimize, ...(a.optimizeFor?.(info) ?? [])]),
        ].filter((p) => installed(project, p.split("/")[0] as string)),
        rolldownOptions: {
          // Preserve side-effect-only Svelte runtime modules (init-operations, disclose-version)
          // so DOM operations are always initialized before mount().
          treeshake: {
            moduleSideEffects: (id: string) =>
              /[\\/]svelte[\\/]src[\\/]internal[\\/](?:init-operations|disclose-version)(?:\.js)?$/.test(
                id,
              )
                ? true
                : undefined,
          },
        },
      },
      server: {
        middlewareMode: true,
        // Errors show in their own frame (frame-core), not as an overlay on every frame.
        hmr: { server: http, overlay: false },
        // Real paths too: Vite checks them (macOS's /var is /private/var).
        fs: { allow: [...new Set([project, HERE].flatMap((p) => [p, realpathSync(p)]))] },
        // diatomic/ holds the workspace's own files, except the frame wrapper, which is code.
        watch: {
          ignored: [
            (path: string) =>
              /[\\/]diatomic[\\/]/.test(path) && !/[\\/]diatomic[\\/]preview\.[jt]sx?$/.test(path),
            "**/.git/**",
            "**/node_modules/**",
          ],
        },
      },
    });
  } catch (error) {
    http.close();
    throw error;
  }
  http.on("request", vite.middlewares);
  let closing: Promise<void> | undefined;
  return {
    origin,
    vite,
    close() {
      closing ??= (async () => {
        await vite.close();
        await new Promise<void>((done) => http.close(() => done()));
      })();
      return closing;
    },
  };
}
