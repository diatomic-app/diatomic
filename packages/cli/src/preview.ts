import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { type PreviewServer, startPreview } from "@diatomic-app/design";

export interface PreviewManager {
  url(): string | undefined;
  /** Start the preview if it isn't running yet. */
  ensure(): Promise<void>;
  /** Pass the agent's tool calls to the open page, so the frames it's changing light up. */
  activity(activity: { tool: string; args: unknown; done: boolean }): void;
  close(): Promise<void>;
}

/**
 * Starts the browser preview on demand: right away when the workspace exists, otherwise the
 * first time the agent saves a component or theme, so chatting in a folder doesn't create a
 * diatomic/ folder by itself.
 */
export function createPreviewManager(options: {
  root: string;
  port: number;
  host: string;
  open: boolean;
  /** A component or page to show first: its file or name. */
  focus?: string;
  log: (line: string) => void;
}): PreviewManager {
  let server: PreviewServer | undefined;
  let starting: Promise<void> | undefined;
  const manager: PreviewManager = {
    url: () => server?.url,
    ensure() {
      if (server) return Promise.resolve();
      starting ??= (async () => {
        try {
          server = await startPreview({
            root: options.root,
            port: options.port,
            host: options.host,
          });
          options.log(`Preview: ${server.url}`);
          if (options.open)
            openInBrowser(
              options.focus
                ? `${server.url}?open=${encodeURIComponent(options.focus)}`
                : server.url,
            );
        } catch (error) {
          options.log(`Preview didn't start: ${(error as Error).message}`);
        } finally {
          starting = undefined;
        }
      })();
      return starting;
    },
    activity(activity) {
      server?.agentActivity(activity);
    },
    async close() {
      await server?.close();
    },
  };
  return manager;
}

export function workspaceExists(root: string): boolean {
  return existsSync(root);
}

export function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd as string, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // No browser to open: the URL is printed anyway.
  }
}
