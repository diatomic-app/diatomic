import { dirname, relative, resolve } from "node:path";

/** A file argument, relative to the project (the folder diatomic/ is in); a bare name as is. */
function focusOf(cwd: string, root: string, focus: string): string {
  return /[\\/.]/.test(focus) ? relative(dirname(root), resolve(cwd, focus)) : focus;
}

import { createDesignTools } from "@diatomic-app/agent";
import { type ImportResult, importProject, setupWorkspace } from "@diatomic-app/design";
import { builtinSession } from "../agents/builtin.js";
import { createAgentHub, type HubAgent, hubAgents } from "../agents/hub.js";
import { installedAgents } from "../agents/registry.js";
import type { CliOptions } from "../args.js";
import { loadConfig, resolveAuth, saveConfig } from "../config.js";
import { createPreviewManager, type PreviewManager } from "../preview.js";
import { runProjectBuild } from "../project-build.js";
import { dim } from "../render.js";

/** One short summary of an import. The agent's project_scan tool gives the full detail. */
export function summarizeImport(result: ImportResult, cwd: string, root: string): string {
  const { scan } = result;
  const sources = [...new Set(Object.values(scan.themeSources).map((s) => s.split(" in ").pop()))];
  const found = `Found ${scan.tokens.length} tokens and ${scan.components.length} components in ${scan.filesScanned} files.`;
  const theme = sources.length ? ` Theme from ${sources.join(", ")}.` : "";
  const removed = result.removed.length
    ? ` Removed ${result.removed.length} stand-ins from an older import.`
    : "";
  return `${found}${theme}\nSaved the theme to ${relative(cwd, root) || "."}/. The preview renders your components from source.${removed}`;
}

/** `diatomic import`: pull the project's design tokens into diatomic/ again. */
export async function importCommand(cwd: string, root: string): Promise<number> {
  const result = await importProject(cwd, root);
  process.stdout.write(`${summarizeImport(result, cwd, root)}\n`);
  return 0;
}

/** `diatomic preview`: set up diatomic/ on the first run, then serve the live preview. */
export async function preview(options: CliOptions, cwd: string, root: string): Promise<number> {
  const setup = await setupWorkspace(cwd, root);
  if (setup.imported) process.stdout.write(`${summarizeImport(setup.imported, cwd, root)}\n`);
  else if (setup.created)
    process.stdout.write(
      `No tokens or components found here, so ${relative(cwd, root)}/ starts with a few starters.\n`,
    );
  // The chat goes to an agent that's installed here, or to Diatomic's own on an API key. None of
  // them starts until the person sends a prompt or opens the agent menu.
  const config = await loadConfig();
  const auth = resolveAuth(config, options);
  let server: PreviewManager | undefined;
  const ctx = {
    cwd,
    mcp: mcpCommand(cwd),
    yolo: options.yolo,
    // Answering a comment changes nothing in the design.
    writeTools: createDesignTools({ workspace: root, projectRoot: cwd })
      .filter((t) => !t.annotations.readOnlyHint && t.name !== "comment_reply")
      .map((t) => t.name),
  };
  const agents: HubAgent[] = hubAgents(await installedAgents(), ctx);
  if (auth.source !== "none")
    agents.push({
      id: "diatomic",
      label: "Diatomic",
      open: () =>
        builtinSession(auth, {
          ...ctx,
          root,
          previewUrl: () => server?.url(),
          onFocus: (target) => server?.focus(target),
        }),
    });
  // Whoever opens the page can prompt the agent, so it isn't offered to other computers.
  const local = ["127.0.0.1", "localhost", "::1"].includes(options.host);
  const hub =
    agents.length && local
      ? createAgentHub({
          cwd,
          agents,
          ...(config.previewChat ? { saved: config.previewChat } : {}),
          save: async (previewChat) => saveConfig({ ...(await loadConfig()), previewChat }),
          status: (status) => server?.setAgentStatus(status),
          chat: (message) => server?.pushChat(message),
          activity: (activity) => server?.activity(activity),
        })
      : undefined;
  server = createPreviewManager({
    root,
    port: options.previewPort,
    host: options.host,
    open: options.open,
    ...(options.focus ? { focus: focusOf(cwd, root, options.focus) } : {}),
    ...(hub
      ? {
          onPrompt: hub.prompt,
          agentStatus: hub.status,
          agents: hub,
          onStop: hub.stop,
          onUndo: hub.undo,
        }
      : {}),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  if (options.build) {
    const built = await runProjectBuild(cwd, {
      log: (line) => process.stdout.write(`${line}\n`),
    });
    if (!built.ok) {
      process.stderr.write(
        `Project build failed (exit ${built.exitCode ?? "error"}): ${built.command}\n`,
      );
      return 1;
    }
  }
  await server.ensure();
  if (!server.url()) return 1;
  if (hub)
    process.stdout.write(
      `Chat: ${hub.status().label} answers in the preview's side panel${agents.length > 1 ? `, where you can switch to ${agentList(agents, hub.status().agent)}` : ""}.\n`,
    );
  process.stdout.write(dim("Updates live as you or the agent edit diatomic/. Ctrl+C to stop.\n"));
  await new Promise<void>((done) => {
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
  await hub?.close();
  await server.close();
  return 0;
}

const agentList = (agents: HubAgent[], active: string | undefined) =>
  new Intl.ListFormat("en-GB", { type: "disjunction" }).format(
    agents.filter((a) => a.id !== active).map((a) => a.label),
  );

/** Starts this copy of Diatomic's MCP server for an agent, without a second preview. */
function mcpCommand(cwd: string): string[] {
  const launcher = process.env.DIATOMIC_LAUNCHER;
  const start = launcher ? [launcher] : [process.execPath, process.argv[1] ?? ""];
  return [...start, "mcp", "--in-preview", "-C", cwd];
}
