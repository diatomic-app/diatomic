/**
 * One of the project's own components (or pages) as a self-contained script and stylesheet, so
 * it can run where the live preview's server can't be reached: the view an MCP client shows in
 * the chat, which is a sandboxed frame with no network access. It's the same entry the live
 * frames load, built once with Vite, with images and fonts inlined.
 */

import { realpathSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { type Plugin, searchForWorkspaceRoot, build as viteBuild } from "vite";
import { scanContext } from "../context.js";
import { loadExamples } from "../examples.js";
import type { Framework } from "../frameworks.js";
import { scanProject } from "../infer.js";
import { slugify } from "../spec.js";
import { indexLive, type LiveBuild, type LiveComponent, unsupported } from "./build.js";
import { entryFor, FRAME_STYLE, projectSetup } from "./server.js";

export interface ComponentBundle {
  slug: string;
  name: string;
  /** Source file, relative to the project. */
  file: string;
  framework: Framework;
  /** Set for a page: its route. */
  route?: string;
  /** Variant props found in the source, which the bundle renders each value of. */
  props: Record<string, string[]>;
  /** The script that renders it into #root, as an IIFE. */
  js: string;
  css: string;
}

const ENTRY = "virtual:diatomic-bundle";
const USAGE = "/@diatomic/usage.tsx";
const USAGE_FRAMEWORKS: readonly Framework[] = ["react", "preact", "solid"];

/** Index the project once, the way the live preview does. */
async function indexProject(project: string, workspace: string): Promise<LiveBuild> {
  const [scan, context, examples] = await Promise.all([
    scanProject(project),
    scanContext(project),
    loadExamples(workspace),
  ]);
  return indexLive(scan, { pages: context.pages, examples });
}

/** The component a person or agent means: its file, name, route, slug, or a part of its file. */
export function findComponent(
  components: readonly LiveComponent[],
  wanted: string,
): LiveComponent | undefined {
  const query = wanted.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const lower = query.toLowerCase();
  return (
    components.find((c) => c.file === query) ??
    components.find((c) => c.name === query || c.route === query) ??
    components.find((c) => c.name.toLowerCase() === lower || c.slug === lower) ??
    components.find((c) => c.parts.includes(query)) ??
    components.find((c) => c.slug === slugify(query)) ??
    components.find(
      (c) =>
        basename(c.file)
          .replace(/\.\w+$/, "")
          .toLowerCase() === lower,
    )
  );
}

function notFound(components: readonly LiveComponent[], wanted: string, project: string): Error {
  if (!components.length)
    return new Error(
      `No components found in ${project}. If that isn't your project, start Diatomic in its folder, or with -C <folder>. If it is, run diatomic doctor there.`,
    );
  const word = slugify(basename(wanted).replace(/\.\w+$/, ""));
  const near = components.filter((c) => c.slug.includes(word) || word.includes(c.slug));
  const list = (near.length ? near : components).slice(0, 30).map((c) => `${c.name} (${c.file})`);
  return new Error(`No component "${wanted}" in this project. Found: ${list.join(", ")}`);
}

/** What the bundle's entry needs that isn't a file: the entry itself and the inline usage. */
function bundlePlugin(entry: string, usage: string | undefined, allowed: string[]): Plugin {
  return {
    name: "diatomic:bundle",
    enforce: "pre",
    async resolveId(id, importer) {
      if (id === ENTRY || id === USAGE) return id === ENTRY ? `\0${ENTRY}` : id;
      if (importer !== USAGE) return undefined;
      // The usage is written by an agent, so it may only import code: packages and the
      // project's own modules, never other files' contents (?raw) or files outside the project.
      if (id.includes("?")) throw new Error(`usage can't import "${id}": no query suffixes`);
      const found = await this.resolve(id, join(allowed[0] as string, "usage.tsx"), {
        skipSelf: true,
      });
      if (!found) throw new Error(`usage imports "${id}", which can't be found`);
      const file = found.id.split("?")[0] as string;
      const inside =
        file.startsWith("\0") ||
        file.split(/[\\/]/).includes("node_modules") ||
        allowed.some((dir) => file.startsWith(dir + sep) || file.startsWith(`${dir}/`));
      if (!inside) throw new Error(`usage can't import "${id}": it's outside this project`);
      return found;
    },
    load(id) {
      if (id === `\0${ENTRY}`) return entry;
      if (id === USAGE) return usage;
      return undefined;
    },
  };
}

/** A build error without the bundler's stack trace, and plain when it's a missing package. */
export function buildError(text: string, project: string): string {
  const missing = /failed to resolve import "([^"]+)" from "([^"]+)"/i.exec(text);
  if (missing) {
    const from = relative(project, missing[2] as string);
    return `${from} imports "${missing[1]}", which isn't installed or can't be found.`;
  }
  return text
    .split("\n")
    .filter((line) => !/^\s+at /.test(line))
    .join("\n")
    .replaceAll(`${project}${sep}`, "")
    .trim()
    .slice(0, 1200);
}

// Vite reads NODE_ENV while it builds, so builds run one at a time and put it back after.
let queue: Promise<unknown> = Promise.resolve();
function inProduction<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(async () => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      return await run();
    } finally {
      if (before === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = before;
    }
  });
  queue = next.catch(() => {});
  return next;
}

export interface BundleOptions {
  /** The project's root folder. */
  project: string;
  /** The diatomic/ workspace, for saved examples. Default: project/diatomic. */
  workspace?: string;
  /** Component name, file, page route or slug. */
  component: string;
  /**
   * A TSX module whose default export uses the component, for one that needs composing
   * (a dialog with its trigger and content). Rendered instead of the variants.
   */
  usage?: string;
}

/** Build one component. Throws an error that says why when it can't be built. */
export async function bundleComponent(options: BundleOptions): Promise<ComponentBundle> {
  const project = resolve(options.project);
  const index = await indexProject(project, options.workspace ?? join(project, "diatomic"));
  const found = findComponent(index.components, options.component);
  if (!found) throw notFound(index.components, options.component, project);
  const why = found.error ?? unsupported(project, found.framework);
  if (why) throw new Error(why);
  if (options.usage && !USAGE_FRAMEWORKS.includes(found.framework))
    throw new Error(
      `usage takes TSX, and ${found.name} is a ${found.framework} component. Save examples for it with component_examples_save instead.`,
    );

  const { info, plugins, define, resolve: resolution } = await projectSetup(project, index);
  const target: LiveComponent = options.usage ? { ...found, props: {}, parts: [] } : { ...found };
  if (options.usage) {
    delete target.stories;
    delete target.examples;
    delete target.route;
  }
  const real = [...new Set([project, searchForWorkspaceRoot(project)].map((p) => realpathSync(p)))];
  const allowed = [...new Set([project, ...real])];
  // Pages render without the app's layout, as they do on the canvas by default.
  const entry = entryFor(info, target, index, false, options.usage ? USAGE : undefined);
  if (!entry) throw new Error(`${found.name} can't be rendered`);
  const result = await inProduction(() =>
    viteBuild({
      root: project,
      configFile: false,
      mode: "production",
      logLevel: "silent",
      publicDir: false,
      plugins: [bundlePlugin(entry, options.usage, allowed), ...plugins],
      define,
      resolve: { ...resolution, conditions: ["browser", "module", "import", "default"] },
      build: {
        write: false,
        minify: true,
        sourcemap: false,
        cssCodeSplit: false,
        modulePreload: false,
        reportCompressedSize: false,
        // Nothing can be fetched from inside the view, so every asset goes in the bundle.
        assetsInlineLimit: () => true,
        rolldownOptions: {
          input: ENTRY,
          output: { format: "iife", codeSplitting: false },
        },
      },
    }),
  ).catch((error: Error) => {
    throw new Error(`${found.name} didn't build. ${buildError(error.message, project)}`);
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) =>
    "output" in r ? r.output : [],
  );
  const js = outputs.flatMap((o) => (o.type === "chunk" ? [o.code] : [])).join("\n");
  const css = outputs
    .flatMap((o) => (o.type === "asset" && o.fileName.endsWith(".css") ? [String(o.source)] : []))
    .join("\n");
  return {
    slug: found.slug,
    name: found.route ?? found.name,
    file: found.file,
    framework: found.framework,
    ...(found.route ? { route: found.route } : {}),
    props: options.usage || found.stories || found.examples ? {} : found.props,
    js,
    css: `${css}\n${FRAME_STYLE}`,
  };
}
