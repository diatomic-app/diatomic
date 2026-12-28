import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  type AgentChatMessage,
  type AgentPicker,
  type AgentPrompt,
  type AgentStatus,
  type PreviewServer,
  startPreview,
} from "@diatomic-app/design";

export interface PreviewManager {
  url(): string | undefined;
  /** Start the preview if it isn't running yet. */
  ensure(): Promise<void>;
  /** Pass the agent's tool calls to the open page, so the frames it's changing light up. */
  activity(activity: { tool: string; args: unknown; done: boolean }): void;
  /** Update the agent connection/busy status shown in the preview UI. */
  setAgentStatus(status: AgentStatus): void;
  /** Upsert a chat message in the preview UI's live chat history. */
  pushChat(message: AgentChatMessage): void;
  /** Clear the preview UI's chat history. */
  clearChat(): void;
  /** Open and focus one or more component frames in the preview canvas. */
  focus(target: { slug?: string; file?: string; component?: string }): Promise<string[]>;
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
  onPrompt?: (input: AgentPrompt) => void | Promise<void>;
  agentStatus?: () => AgentStatus;
  agents?: AgentPicker;
  onStop?: () => void;
  onUndo?: (id: string) => Promise<{ restored: string[]; skipped: string[] }>;
  log: (line: string) => void;
}): PreviewManager {
  let server: PreviewServer | undefined;
  let starting: Promise<void> | undefined;
  let latestStatus: AgentStatus | undefined;
  const bufferedChat: AgentChatMessage[] = [];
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
            ...(options.onPrompt ? { onPrompt: options.onPrompt } : {}),
            ...(options.agents ? { agents: options.agents } : {}),
            ...(options.onStop ? { onStop: options.onStop } : {}),
            ...(options.onUndo ? { onUndo: options.onUndo } : {}),
            ...(options.agentStatus
              ? { agentStatus: options.agentStatus }
              : latestStatus
                ? { agentStatus: () => latestStatus as AgentStatus }
                : {}),
          });
          if (latestStatus) server.setAgentStatus(latestStatus);
          for (const msg of bufferedChat) server.pushChat(msg);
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
    async focus(target) {
      await manager.ensure();
      return (await server?.focus(target)) ?? [];
    },
    setAgentStatus(status) {
      latestStatus = status;
      server?.setAgentStatus(status);
    },
    pushChat(message) {
      const idx = bufferedChat.findIndex((m) => m.id === message.id);
      if (idx >= 0) bufferedChat[idx] = message;
      else bufferedChat.push(message);
      if (bufferedChat.length > 100) bufferedChat.splice(0, bufferedChat.length - 100);
      server?.pushChat(message);
    },
    clearChat() {
      bufferedChat.length = 0;
      server?.clearChat();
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
