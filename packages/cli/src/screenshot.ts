/**
 * A picture of a component's page, taken with the browser that's already on this computer. For
 * MCP clients that can't show a live view: most of them show an image, or at least their model
 * sees it. Talks to Chrome over a pipe, so no port is opened and nothing extra is installed.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";

export interface Screenshot {
  /** Base64 PNG. */
  data: string;
  mimeType: "image/png";
  /** What the frame reported: components that threw, contrast problems. */
  errors: string[];
  findings: string[];
}

/** Chrome, Edge, Brave or Chromium, if one is installed. DIATOMIC_CHROME names another. */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.DIATOMIC_CHROME) return existsSync(env.DIATOMIC_CHROME) ? env.DIATOMIC_CHROME : undefined;
  const candidates: string[] = [];
  if (process.platform === "darwin") {
    for (const base of ["/Applications", join(env.HOME ?? "", "Applications")])
      for (const app of ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"])
        candidates.push(join(base, `${app}.app`, "Contents", "MacOS", app));
  } else if (process.platform === "win32") {
    for (const base of [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA])
      if (base)
        candidates.push(
          join(base, "Google", "Chrome", "Application", "chrome.exe"),
          join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
        );
  } else {
    for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean))
      for (const name of [
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "microsoft-edge",
        "brave-browser",
      ])
        candidates.push(join(dir, name));
  }
  return candidates.find((path) => existsSync(path));
}

/** Chrome's DevTools protocol over its debugging pipe: JSON messages, each ended by a NUL. */
class Pipe {
  private nextId = 1;
  private buffer = "";
  private readonly waiting = new Map<
    number,
    { done: (value: never) => void; fail: (error: Error) => void }
  >();

  constructor(private readonly child: ChildProcess) {
    const input = child.stdio[4] as Readable;
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let end = this.buffer.indexOf("\0"); end >= 0; end = this.buffer.indexOf("\0")) {
        const message = JSON.parse(this.buffer.slice(0, end)) as {
          id?: number;
          result?: never;
          error?: { message: string };
        };
        this.buffer = this.buffer.slice(end + 1);
        const wait = message.id !== undefined ? this.waiting.get(message.id) : undefined;
        if (!wait) continue;
        this.waiting.delete(message.id as number);
        if (message.error) wait.fail(new Error(message.error.message));
        else wait.done(message.result as never);
      }
    });
    const stop = (why: string) => {
      for (const wait of this.waiting.values()) wait.fail(new Error(why));
      this.waiting.clear();
    };
    child.on("error", (error) => stop(error.message));
    child.on("exit", () => stop("The browser closed"));
    for (const stream of [child.stdio[3], child.stdio[4]]) stream?.on("error", () => {});
  }

  send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((done, fail) => {
      this.waiting.set(id, { done: done as (value: never) => void, fail });
      (this.child.stdio[3] as Writable).write(
        `${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`,
      );
    });
  }
}

const WIDTH = 760;
const MAX_HEIGHT = 1500;
/** A cold browser on a busy computer can take over 15 seconds to answer, so starting has its own limit. */
const START_MS = 30_000;
const PICTURE_MS = 15_000;
/**
 * The most pixels in a picture. Claude reads an image as 28 px squares, a token each, so this is
 * about 1,500 tokens: https://platform.claude.com/docs/en/build-with-claude/vision
 */
const MAX_PIXELS = 1_150_000;

/** As sharp as MAX_PIXELS allows: 2 for a small component, 1 for a page or a tall one. */
export const scaleFor = (width: number, height: number): number =>
  Math.max(1, Math.min(2, Math.floor(Math.sqrt(MAX_PIXELS / (width * height)) * 100) / 100));
const LISTEN =
  '<script>addEventListener("message",(e)=>{if(e.data?.type==="diatomic:frame")window.__report={...e.data,at:performance.now()}})</script>';

/** Render a page made by frameDocument and take its picture. Throws if the browser can't. */
export async function screenshot(
  chrome: string,
  html: string,
  options: { mode?: "light" | "dark"; page?: boolean } = {},
): Promise<Screenshot> {
  const profile = await mkdtemp(join(tmpdir(), "diatomic-chrome-"));
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--hide-scrollbars",
      "--mute-audio",
      // Chrome refuses to run as root (containers) with its sandbox on.
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const closed = new Promise<void>((done) => {
    child.once("exit", () => done());
    child.once("error", () => done());
  });
  let deadline = setTimeout(() => child.kill("SIGKILL"), START_MS);
  try {
    const cdp = new Pipe(child);
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", {
      url: "about:blank",
    });
    clearTimeout(deadline);
    deadline = setTimeout(() => child.kill("SIGKILL"), PICTURE_MS);
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const size = (width: number, height: number, scale: number) =>
      cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width, height, deviceScaleFactor: scale, mobile: false },
        sessionId,
      );
    const evaluate = async <T>(expression: string) =>
      (
        await cdp.send<{ result: { value: T } }>(
          "Runtime.evaluate",
          { expression, returnByValue: true },
          sessionId,
        )
      ).result.value;

    const width = options.page ? 1280 : WIDTH;
    await size(width, 800, 1);
    const { frameTree } = await cdp.send<{ frameTree: { frame: { id: string } } }>(
      "Page.getFrameTree",
      {},
      sessionId,
    );
    const start = options.mode === "dark" ? '<html data-start="dark"' : "<html";
    await cdp.send(
      "Page.setDocumentContent",
      {
        frameId: frameTree.frame.id,
        html: html.replace("<html", start).replace("<head>", `<head>${LISTEN}`),
      },
      sessionId,
    );

    // Wait until the frame has reported and stopped changing size.
    type Report = { height: number; errors?: string[]; findings?: string[] };
    let report: Report | undefined;
    for (let tries = 0; tries < 50 && !report; tries++) {
      await new Promise((done) => setTimeout(done, 100));
      report = await evaluate<Report | undefined>(
        "window.__report && performance.now() - window.__report.at > 250 ? window.__report : undefined",
      );
    }
    const height = options.page
      ? 800
      : Math.min(MAX_HEIGHT, Math.max(48, Math.ceil(report?.height ?? 800)));
    await size(width, height, scaleFor(width, height));
    const { data } = await cdp.send<{ data: string }>(
      "Page.captureScreenshot",
      { format: "png" },
      sessionId,
    );
    return {
      data,
      mimeType: "image/png",
      errors: report?.errors ?? ["It didn't finish rendering within 5 seconds."],
      findings: report?.findings ?? [],
    };
  } finally {
    clearTimeout(deadline);
    child.kill("SIGKILL");
    await closed;
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
