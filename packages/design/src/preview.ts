/**
 * `diatomic preview`: a local web server that shows the workspace gallery and reloads it in the
 * browser whenever a file in the workspace changes, whether a person or the agent changed it.
 */

import { watch } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { exportComponentCss, exportCssVariables, exportDtcg } from "./export.js";
import { renderGallery } from "./gallery.js";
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
}

export interface PreviewServer {
  url: string;
  close(): Promise<void>;
}

export async function startPreview(options: PreviewOptions): Promise<PreviewServer> {
  const host = options.host ?? "127.0.0.1";
  await mkdir(options.root, { recursive: true });
  const clients = new Set<ServerResponse>();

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
      switch (url.pathname) {
        case "/":
          return send(
            res,
            200,
            "text/html; charset=utf-8",
            renderGallery(await loadWorkspace(options.root), { live: true }),
          );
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

  // Reload every open page shortly after the workspace changes.
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(options.root, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const client of clients) client.write("data: changed\n\n");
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
        throw error;
      }
      port++;
    }
  }
  const actual = (server.address() as AddressInfo).port;
  return {
    url: `http://${host === "0.0.0.0" ? "localhost" : host}:${actual}/`,
    close: async () => {
      clearTimeout(timer);
      watcher.close();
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

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}
