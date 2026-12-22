/**
 * What the agent should know about a project before it builds UI there: its pages (routes) and
 * its docs. Pages show how components are composed for real; docs say how the team wants
 * things done. Static: reads files, runs nothing.
 */

import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { ADAPTERS, type Framework, frameworkDetector } from "./frameworks.js";
import { walk } from "./infer.js";

export interface ProjectPage {
  /** The URL path, e.g. "/settings/[id]". */
  route: string;
  /** Source file, relative to the project. */
  file: string;
  /** Which convention it was found by. */
  router: "next-app" | "next-pages" | "routes" | "nuxt" | "sveltekit";
}

export interface ProjectDoc {
  file: string;
  /** The first heading, or the file name. */
  title: string;
  bytes: number;
  /** The start of the text, to judge whether to read it all. */
  excerpt: string;
}

export interface ProjectContext {
  /** The frameworks the project's package.json files name. */
  frameworks: Framework[];
  pages: ProjectPage[];
  docs: ProjectDoc[];
}

const PAGE_EXT = /\.(tsx|jsx|ts|js|mdx|vue|svelte)$/;

/** The page a file is, under Next's app or pages router or a routes/ folder, if any. */
export function pageOf(file: string): ProjectPage | undefined {
  const app = /^(?:src\/)?app\/(.*?)\/?page\.(tsx|jsx|ts|js|mdx)$/.exec(file);
  if (app) {
    // Route groups "(marketing)" and parallel routes "@modal" don't show in the URL.
    const parts = (app[1] ?? "")
      .split("/")
      .filter((p) => p && !/^\(.*\)$/.test(p) && !p.startsWith("@"));
    return { route: `/${parts.join("/")}`, file, router: "next-app" };
  }
  const pages = /^(?:src\/)?pages\/(.+)\.(tsx|jsx|ts|js|mdx)$/.exec(file);
  if (pages) {
    const path = pages[1] as string;
    if (/^(_app|_document|_error|api\/|.*\/_)/.test(path)) return undefined;
    const route = path.replace(/(^|\/)index$/, "");
    return { route: `/${route}`, file, router: "next-pages" };
  }
  // SvelteKit: src/routes/**/+page.svelte; groups "(app)" don't show in the URL.
  const kit = /^(?:src\/)?routes\/(?:(.*)\/)?\+page\.svelte$/.exec(file);
  if (kit) {
    const parts = (kit[1] ?? "").split("/").filter((p) => p && !/^\(.*\)$/.test(p));
    return { route: `/${parts.join("/")}`, file, router: "sveltekit" };
  }
  // Nuxt: pages/ (app/pages/ in Nuxt 4), [id] params as written.
  const nuxt = /^(?:src\/|app\/)?pages\/(.+)\.vue$/.exec(file);
  if (nuxt) {
    const route = (nuxt[1] as string).replace(/(^|\/)index$/, "");
    return { route: `/${route}`, file, router: "nuxt" };
  }
  const routes = /^(?:src\/|app\/)?routes\/(.+)\.(tsx|jsx)$/.exec(file);
  if (routes) {
    const name = (routes[1] as string).replace(/\.lazy$/, "");
    if (/(^|\/)(__root|root)$/.test(name)) return undefined;
    // TanStack Router: "-" files and folders are left out of the route tree.
    if (/(^|\/)-/.test(name)) return undefined;
    const path = name
      .split("/")
      // Route groups "(auth)" don't show in the URL.
      .filter((p) => !/^\(.*\)$/.test(p))
      .join("/")
      .replace(/\./g, "/")
      .replace(/(^|\/)(index|_index|route)$/, "")
      .replace(/(^|\/)\$(\w+)/g, "$1[$2]")
      .replace(/(^|\/)_[^/]*/g, "");
    return { route: `/${path}`.replace(/\/+/g, "/"), file, router: "routes" };
  }
  return undefined;
}

const DOC_NAME =
  /^(readme|contributing|design|style-?guide|brand|agents|claude|guidelines|architecture)(\.[\w-]+)?\.(md|mdx|txt)$/i;
const MAX_DOC_FILES = 60;
/** The docs described with their first lines. They come top level first; the rest get a title. */
const EXCERPTS = 8;

function isDoc(file: string): boolean {
  if (
    !/\.(md|mdx)$/i.test(file) ||
    /(^|\/)(changelog|license|code_of_conduct|security)\.md$/i.test(file)
  )
    return false;
  if (DOC_NAME.test(basename(file))) return true;
  return (
    /^(docs?|documentation|design|guidelines|\.storybook)\//i.test(file) || /\.mdx$/i.test(file)
  );
}

function titleOf(text: string, file: string): string {
  const heading = /^#\s+(.+)$/m.exec(text)?.[1] ?? /^title:\s*["']?(.+?)["']?$/m.exec(text)?.[1];
  return (heading ?? basename(file)).trim().slice(0, 120);
}

/** Find the project's pages and docs. */
export async function scanContext(root: string): Promise<ProjectContext> {
  const files = (await walk(root, 20_000)).map((f) => relative(root, f).split(sep).join("/"));
  const pages = files
    .filter((f) => PAGE_EXT.test(f))
    .flatMap((f) => {
      const page = pageOf(f);
      return page ? [page] : [];
    })
    .sort((a, b) => a.route.localeCompare(b.route))
    // Two files for one route in a routes/ folder: the index is the page, a route.tsx its layout.
    .filter(
      (p, i, all) =>
        !(
          p.router === "routes" &&
          /(^|\/)route\.(tsx|jsx)$/.test(p.file) &&
          all.some((q, j) => j !== i && q.route === p.route && q.router === "routes")
        ),
    );
  const docs: ProjectDoc[] = [];
  const candidates = files
    .filter(isDoc)
    // Top-level docs first, then by depth, so the README leads.
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, MAX_DOC_FILES);
  for (const file of candidates) {
    const path = join(root, file);
    const bytes = (await stat(path).catch(() => undefined))?.size ?? 0;
    if (bytes > 2_000_000) continue;
    const text = await readFile(path, "utf8").catch(() => "");
    const body = text.replace(/^---[\s\S]*?---\s*/, "");
    docs.push({
      file,
      title: titleOf(text, file),
      bytes,
      excerpt: body.replace(/\s+/g, " ").trim().slice(0, 280),
    });
  }
  // Every package.json in the project, so a monorepo's packages count too.
  const detector = frameworkDetector(root);
  for (const f of files)
    if (f === "package.json" || f.endsWith("/package.json"))
      await detector.forFile(join(root, dirname(f), "index.tsx"));
  return { frameworks: detector.found(), pages, docs };
}

/** The context as text for the agent. */
export function describeContext(context: ProjectContext, search?: string): string {
  const wanted = search?.trim().toLowerCase();
  if (wanted) {
    const has = (...parts: string[]) => parts.join(" ").toLowerCase().includes(wanted);
    context = {
      ...context,
      pages: context.pages.filter((p) => has(p.route, p.file)),
      docs: context.docs.filter((d) => has(d.file, d.title, d.excerpt)),
    };
    if (!context.pages.length && !context.docs.length)
      return `No page or doc matches ${JSON.stringify(search)}.`;
  }
  const lines: string[] = [];
  lines.push(
    context.frameworks.length
      ? `Framework: ${context.frameworks.map((f) => ADAPTERS[f].label).join(", ")}. Write new components in it.`
      : "Framework: none found in package.json.",
    "",
  );
  if (context.pages.length) {
    lines.push(`Pages (${context.pages.length}):`);
    for (const p of context.pages.slice(0, 50)) lines.push(`  ${p.route}  ${p.file}`);
    if (context.pages.length > 50)
      lines.push(`  and ${context.pages.length - 50} more: pass search to find one`);
  } else
    lines.push(
      "Pages: none found (Next.js app/ or pages/, Nuxt pages/, SvelteKit routes/, or a routes/ folder).",
    );
  if (context.docs.length) {
    lines.push("", `Docs (${context.docs.length}):`);
    for (const [i, d] of context.docs.entries()) {
      const start = i < EXCERPTS ? d.excerpt.slice(0, 160) : "";
      lines.push(`  ${d.file}: ${d.title}${start ? ` | ${start}` : ""}`);
    }
  } else lines.push("", "Docs: none found.");
  return lines.join("\n");
}
