/**
 * `diatomic preview`: a local web server that shows the workspace gallery and reloads it in the
 * browser whenever a file in the workspace changes, whether a person or the agent changed it.
 */

import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { exportComponentCss, exportCssVariables, exportDtcg } from "./export.js";
import { renderGallery } from "./gallery.js";
import { liveFrameHtml } from "./live/build.js";
import { type LiveProject, liveProject } from "./live/project.js";
import { slugify } from "./spec.js";
import type { Theme } from "./theme.js";
import {
  addComment,
  loadWorkspace,
  saveComponent,
  saveLayout,
  saveTheme,
  updateComment,
} from "./workspace.js";

export interface PreviewOptions {
  /** The workspace folder (…/diatomic). */
  root: string;
  port?: number;
  host?: string;
  /** Try the next ports when the port is taken. Default: 10. */
  portAttempts?: number;
  /**
   * The project whose own components to render live from source (React for now). Default:
   * the workspace's parent folder. Pass false to show only the workspace's specs.
   */
  project?: string | false;
}

export interface PreviewServer {
  url: string;
  /**
   * Tell open pages what the agent is doing, so the frames it's changing light up: call with
   * done false when a tool starts and true when it ends.
   */
  agentActivity(activity: { tool: string; args: unknown; done: boolean }): void;
  close(): Promise<void>;
}

export async function startPreview(options: PreviewOptions): Promise<PreviewServer> {
  const host = options.host ?? "127.0.0.1";
  await mkdir(options.root, { recursive: true });
  const clients = new Set<ServerResponse>();
  const notify = () => {
    for (const client of clients) client.write("data: changed\n\n");
  };
  const emit = (event: string, data: unknown) => {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) client.write(line);
  };
  /** The frames a set of changed files belongs to: spec files by name, sources by build. */
  const slugsFor = async (files: string[]): Promise<string[]> => {
    const build = live ? await live.current() : undefined;
    const out = new Set<string>();
    for (const f of files) {
      const spec = /(?:^|\/)components\/([a-z0-9-]+)\.json$/.exec(f);
      if (spec) out.add(spec[1] as string);
      for (const c of build?.components ?? []) if (c.file === f || c.stories === f) out.add(c.slug);
    }
    return [...out];
  };
  const projectRoot = options.project === undefined ? dirname(options.root) : options.project;
  const live: LiveProject | undefined = projectRoot
    ? liveProject(projectRoot, {
        taken: async () =>
          new Set(
            (await loadWorkspace(options.root)).components.flatMap((c) =>
              c.spec ? [c.spec.slug] : [],
            ),
          ),
        onBuild: (_build, changed) => {
          notify();
          void slugsFor(changed).then((slugs) => {
            if (slugs.length) emit("changed", { slugs });
          });
        },
      })
    : undefined;
  void live?.current();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "POST") {
        // Only the preview page itself may write: same origin and a JSON body, which a form on
        // another site can't send without a CORS preflight this server never answers.
        if (
          !sameOrigin(req, host) ||
          !/^application\/json\b/.test(req.headers["content-type"] ?? "")
        ) {
          return send(res, 403, "text/plain", "Forbidden");
        }
        const body = await readJson(req);
        if (url.pathname === "/api/layout") {
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(await saveLayout(options.root, body)),
          );
        }
        if (url.pathname === "/api/component") {
          const { spec } = await saveComponent(options.root, (body as { spec?: unknown }).spec);
          return send(res, 200, "application/json", JSON.stringify(spec));
        }
        if (url.pathname === "/api/theme") {
          const theme = await saveTheme(options.root, body as Partial<Theme>);
          return send(res, 200, "application/json", JSON.stringify(theme));
        }
        if (url.pathname === "/api/comments") {
          const b = body as { slug?: unknown; x?: unknown; y?: unknown; text?: unknown };
          const comment = await addComment(options.root, {
            slug: b.slug,
            x: b.x,
            y: b.y,
            text: b.text,
          });
          return send(res, 200, "application/json", JSON.stringify(comment));
        }
        const match = /^\/api\/comments\/([\w-]+)$/.exec(url.pathname);
        if (match) {
          const b = body as { reply?: unknown; resolved?: unknown };
          const comment = await updateComment(options.root, match[1] as string, {
            ...(b.reply !== undefined ? { reply: b.reply } : {}),
            ...(b.resolved !== undefined ? { resolved: b.resolved } : {}),
          });
          return send(res, 200, "application/json", JSON.stringify(comment));
        }
        return send(res, 404, "text/plain", "Not found");
      }
      if (url.pathname.startsWith("/live/")) return serveLive(res, url.pathname.slice(6));
      switch (url.pathname) {
        case "/": {
          const info = await projectMeta(projectRoot || dirname(options.root));
          return send(
            res,
            200,
            "text/html; charset=utf-8",
            renderGallery(await loadWorkspace(options.root), {
              live: true,
              ...(live ? { project: await live.current() } : {}),
              projectName: info.name,
              ...(info.branch ? { branch: info.branch } : {}),
            }),
          );
        }
        case "/events":
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          res.write(": connected\n\n");
          clients.add(res);
          req.on("close", () => clients.delete(res));
          return;
        case "/api/workspace": {
          const ws = await loadWorkspace(options.root);
          return send(
            res,
            200,
            "application/json",
            JSON.stringify({ theme: ws.theme, components: ws.components }, null, 2),
          );
        }
        case "/export/tokens.json":
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(exportDtcg((await loadWorkspace(options.root)).tokens), null, 2),
          );
        case "/export/tokens.css":
          return send(
            res,
            200,
            "text/css",
            exportCssVariables((await loadWorkspace(options.root)).tokens),
          );
        case "/export/components.css": {
          const ws = await loadWorkspace(options.root);
          const css = ws.components.flatMap((c) =>
            c.spec ? [exportComponentCss(c.spec, ws.tokens)] : [],
          );
          return send(res, 200, "text/css", [exportCssVariables(ws.tokens), ...css].join("\n\n"));
        }
        case "/healthz":
          return send(res, 200, "text/plain", "ok");
        default:
          return send(res, 404, "text/plain", "Not found");
      }
    } catch (error) {
      const status = error instanceof BadRequest || req.method === "POST" ? 400 : 500;
      return send(res, status, "text/plain", (error as Error).message);
    }
  });

  /**
   * The project's components, rendered in sandboxed frames: the frames have no origin of their
   * own, so their files are served to any origin, and they can't call the preview's API.
   */
  async function serveLive(res: ServerResponse, path: string): Promise<void> {
    const build = live ? await live.current() : undefined;
    const headers = { "access-control-allow-origin": "*", "cache-control": "no-store" };
    const frame = /^frame\/([a-z0-9-]+)$/.exec(path);
    if (build && frame) {
      const html = liveFrameHtml(build, frame[1] as string);
      if (html) {
        res.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8" }).end(html);
        return;
      }
    }
    const asset = build?.assets.get(path);
    if (!asset) {
      res.writeHead(404, { ...headers, "content-type": "text/plain" }).end("Not found");
      return;
    }
    res
      .writeHead(200, { ...headers, "content-type": `${asset.type}; charset=utf-8` })
      .end(asset.body);
  }

  // Reload every open page shortly after the workspace changes.
  let timer: NodeJS.Timeout | undefined;
  let touched = new Set<string>();
  const watcher = watch(options.root, { recursive: true }, (_event, file) => {
    if (file) touched.add(file.toString().split(sep).join("/"));
    clearTimeout(timer);
    timer = setTimeout(() => {
      notify();
      const files = [...touched].filter((f) => /^components\/[^/]+\.json$/.test(f));
      touched = new Set();
      void slugsFor(files).then((slugs) => {
        if (slugs.length) emit("changed", { slugs });
      });
    }, 80);
  });

  const attempts = options.portAttempts ?? 10;
  let port = options.port ?? 4800;
  for (let i = 0; ; i++) {
    try {
      await new Promise<void>((done, fail) => {
        server.once("error", fail);
        server.listen(port, host, () => {
          server.off("error", fail);
          done();
        });
      });
      break;
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "EADDRINUSE" ||
        i + 1 >= attempts ||
        port === 0
      ) {
        watcher.close();
        live?.close();
        throw error;
      }
      port++;
    }
  }
  const actual = (server.address() as AddressInfo).port;
  const projectPath = projectRoot || dirname(options.root);
  return {
    url: `http://${host === "0.0.0.0" ? "localhost" : host}:${actual}/`,
    agentActivity({ tool, args, done }) {
      const a = (args ?? {}) as Record<string, unknown>;
      const files: string[] = [];
      if (typeof a.path === "string") {
        const abs = isAbsolute(a.path) ? a.path : join(projectPath, a.path);
        files.push(relative(projectPath, abs).split(sep).join("/"));
      }
      const name =
        (a.spec as { name?: unknown } | undefined)?.name ?? a.name ?? a.component ?? undefined;
      if (typeof name === "string") files.push(`components/${slugify(name)}.json`);
      void slugsFor(files).then((slugs) => emit("agent", { tool, slugs, done }));
    },
    close: async () => {
      clearTimeout(timer);
      watcher.close();
      live?.close();
      for (const client of clients) client.end();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

class BadRequest extends Error {}

/** Same origin, on a local or configured host name (which also stops DNS rebinding). */
function sameOrigin(req: IncomingMessage, host: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(`http://${req.headers.host ?? ""}`).hostname;
  } catch {
    return false;
  }
  const allowed = new Set(["127.0.0.1", "localhost", "[::1]", host]);
  if (!allowed.has(hostname)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new BadRequest("Body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BadRequest("Body must be JSON");
  }
}

const execFileAsync = promisify(execFile);

type ProjectMeta = { name: string; branch?: string };
const metaCache = new Map<string, { at: number; meta: Promise<ProjectMeta> }>();

/** Project name and branch, re-read at most every few seconds: the page reloads on every save. */
function projectMeta(dir: string): Promise<ProjectMeta> {
  const hit = metaCache.get(dir);
  if (hit && Date.now() - hit.at < 5000) return hit.meta;
  const meta = readProjectMeta(dir);
  metaCache.set(dir, { at: Date.now(), meta });
  return meta;
}

async function readProjectMeta(dir: string): Promise<ProjectMeta> {
  let name = basename(dir);
  try {
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: unknown };
    if (typeof pkg.name === "string" && pkg.name.trim()) name = pkg.name.trim();
  } catch {
    // No package.json: folder name is fine.
  }
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dir,
      timeout: 1500,
    });
    const branch = stdout.trim();
    if (branch && branch !== "HEAD") return { name, branch };
  } catch {
    // Not a git repo or git unavailable.
  }
  return { name };
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}
