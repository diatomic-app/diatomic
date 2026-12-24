import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { type AcpAsking, acpSession } from "./acp.js";
import { claudeSession } from "./claude.js";
import { codexSession } from "./codex.js";
import { parseLine } from "./process.js";
import type { AgentSession, SessionContext } from "./types.js";

export interface LocalAgent {
  id: string;
  label: string;
  /** The command looked for on the PATH. */
  command: string;
  /** False for an agent that has no way to ask before it changes files. */
  asks: boolean;
  open(path: string, ctx: SessionContext): AgentSession;
}

const acp = (
  id: string,
  label: string,
  command: string,
  args: string[],
  asking?: AcpAsking,
): LocalAgent => ({
  id,
  label,
  command,
  asks: true,
  open: (path, ctx) => acpSession(path, args, label, ctx, asking),
});

/** OpenCode changes files and runs commands without asking, unless its config says to ask. */
function openCodeAsks(ctx: SessionContext): Record<string, string> {
  const own = parseLine(process.env.OPENCODE_CONFIG_CONTENT ?? "") ?? {};
  const permission = {
    ...(typeof own.permission === "object" ? own.permission : {}),
    edit: "ask",
    bash: "ask",
    ...Object.fromEntries(ctx.writeTools.map((t) => [`diatomic_${t}`, "ask"])),
  };
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...own, permission }) };
}

/** The agents the preview can talk to, in the order they're offered. */
export const LOCAL_AGENTS: readonly LocalAgent[] = [
  { id: "claude", label: "Claude Code", command: "claude", asks: true, open: claudeSession },
  acp("antigravity", "Antigravity", "agy", ["acp", "--process-per-session"]),
  { id: "codex", label: "Codex", command: "codex", asks: true, open: codexSession },
  acp("opencode", "OpenCode", "opencode", ["acp"], { env: openCodeAsks }),
  acp("gemini", "Gemini CLI", "gemini", ["--acp"], { sessionMode: "default" }),
  // Pi has no permission step at all.
  { ...acp("pi", "Pi", "pi-acp", []), asks: false },
  acp("grok", "Grok Build", "grok", ["agent", "stdio"]),
];

export interface InstalledAgent {
  agent: LocalAgent;
  path: string;
  version?: string;
}

/**
 * Where a command is on the PATH. On Windows only real programs count: a .cmd file needs a
 * shell to run, and prompts must never pass through one.
 */
export function findCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const file = process.platform === "win32" ? `${command}.exe` : command;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const path = join(dir, file);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

function readVersion(path: string): Promise<string | undefined> {
  return new Promise((done) => {
    const child = execFile(path, ["--version"], { timeout: 5000 }, (error, stdout) =>
      done(error ? undefined : /\d+\.\d+[\w.-]*/.exec(stdout)?.[0]),
    );
    child.stdin?.end();
  });
}

/** The agents installed on this computer, with their versions. */
export async function installedAgents(
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstalledAgent[]> {
  const found = LOCAL_AGENTS.flatMap((agent) => {
    const path = findCommand(agent.command, env);
    return path ? [{ agent, path }] : [];
  });
  return Promise.all(
    found.map(async (f) => {
      const version = await readVersion(f.path);
      return { ...f, ...(version ? { version } : {}) };
    }),
  );
}
