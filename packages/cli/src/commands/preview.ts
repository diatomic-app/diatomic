import { dirname, relative, resolve } from "node:path";

/** A file argument, relative to the project (the folder diatomic/ is in); a bare name as is. */
function focusOf(cwd: string, root: string, focus: string): string {
  return /[\\/.]/.test(focus) ? relative(dirname(root), resolve(cwd, focus)) : focus;
}

import { createDesignTools, PROVIDER_IDS, PROVIDER_PRESETS } from "@diatomic-app/agent";
import {
  type AgentAuthState,
  type AgentLoginInput,
  type ImportResult,
  importProject,
  setupWorkspace,
} from "@diatomic-app/design";
import { builtinSession } from "../agents/builtin.js";
import { createAgentHub, type HubAgent, type HubAuth, hubAgents } from "../agents/hub.js";
import { installedAgents } from "../agents/registry.js";
import type { CliOptions } from "../args.js";
import { createShowTools } from "../component-show.js";
import {
  clearApiKey,
  configPath,
  loadConfig,
  looksLikeApiKey,
  normalizeProviderId,
  type ResolvedAuth,
  resolveAuth,
  saveConfig,
} from "../config.js";
import { fetchModels } from "../login.js";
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
  const designTools = createDesignTools({ workspace: root, projectRoot: cwd });
  const showTools = createShowTools({ project: cwd, workspace: root, canvas: true });
  const ctx = {
    cwd,
    mcp: mcpCommand(cwd),
    yolo: options.yolo,
    // Answering a comment changes nothing in the design.
    writeTools: designTools
      .filter((t) => !t.annotations.readOnlyHint && t.name !== "comment_reply")
      .map((t) => t.name),
    tools: [...designTools, ...showTools].map((t) => t.name),
  };
  const makeBuiltin = (resolved: ResolvedAuth): HubAgent => ({
    id: "diatomic",
    label: "Diatomic",
    open: () =>
      builtinSession(resolved, {
        ...ctx,
        root,
        previewUrl: () => server?.url(),
        onFocus: (target) => server?.focus(target),
      }),
  });
  const agents: HubAgent[] = hubAgents(await installedAgents(), ctx);
  if (auth.source !== "none") agents.push(makeBuiltin(auth));
  const hubAuth: HubAuth = {
    initialSource: auth.source,
    async state(): Promise<AgentAuthState> {
      const current = await loadConfig();
      const resolved = resolveAuth(current, options);
      const providers = PROVIDER_IDS.map((id) => {
        const preset = PROVIDER_PRESETS[id];
        const info = resolveAuth(current, { provider: id });
        return {
          id,
          label: preset.label,
          ...(preset.keyUrl ? { keyUrl: preset.keyUrl } : {}),
          baseUrl: preset.baseUrl,
          defaultModel: preset.defaultModel,
          requiresKey: id !== "custom",
          configured: info.source !== "none",
          ...(info.source !== "none" ? { source: info.source } : {}),
        };
      });
      return {
        provider: resolved.provider,
        source: resolved.source,
        model: resolved.model,
        baseUrl: resolved.baseUrl,
        providers,
      };
    },
    async fetchModels(input: AgentLoginInput) {
      const provider = normalizeProviderId(input.provider);
      if (!provider) return { models: [], error: `Unknown provider "${input.provider}".` };
      const preset = PROVIDER_PRESETS[provider];
      const current = await loadConfig();
      const existing = resolveAuth(current, { provider });
      const apiKey = input.apiKey?.trim() || existing.apiKey;
      const baseUrl = (input.baseUrl?.trim() || existing.baseUrl || preset.baseUrl).replace(
        /\/+$/,
        "",
      );
      if (provider === "custom" && !/^https?:\/\//i.test(baseUrl)) {
        return { models: [], error: "Base URL must start with http:// or https://" };
      }
      if (provider !== "custom" && !apiKey) {
        return { models: [], error: `Enter your ${preset.label} API key first.` };
      }
      const res = await fetchModels(provider, baseUrl, apiKey);
      return {
        models: res.models.map((m) => ({ id: m.id, name: m.name ? `${m.name} (${m.id})` : m.id })),
        ...(res.error ? { error: res.error } : {}),
      };
    },
    async login(input: AgentLoginInput): Promise<HubAgent | undefined> {
      const provider = normalizeProviderId(input.provider);
      if (!provider) throw new Error(`Unknown provider "${input.provider}".`);
      const preset = PROVIDER_PRESETS[provider];
      const current = await loadConfig();
      const existing = resolveAuth(current, { provider });
      const key = input.apiKey?.trim();
      const baseUrl = (input.baseUrl?.trim() || existing.baseUrl || preset.baseUrl).replace(
        /\/+$/,
        "",
      );
      if (provider === "custom") {
        if (!/^https?:\/\//i.test(baseUrl)) {
          throw new Error("Base URL must start with http:// or https://");
        }
        if (key && !looksLikeApiKey(key, provider)) {
          throw new Error("API key cannot contain spaces or control characters.");
        }
      } else if (key) {
        if (!looksLikeApiKey(key, provider)) {
          throw new Error("API keys must be at least 12 characters with no spaces.");
        }
      } else if (existing.source === "none") {
        throw new Error(`Enter your ${preset.label} API key.`);
      }
      const model =
        input.model?.trim() ||
        (current.provider === provider && current.model ? current.model : preset.defaultModel);
      const apiKeys = { ...current.apiKeys };
      if (key) apiKeys[provider] = key;
      const nextConfig = {
        ...current,
        provider,
        model,
        ...(provider === "custom" ? { baseUrl } : {}),
        ...(Object.keys(apiKeys).length > 0 ? { apiKeys } : {}),
        ...(provider === "anthropic" && key ? { anthropicApiKey: key } : {}),
      };
      await saveConfig(nextConfig);
      const resolved = resolveAuth(nextConfig, { ...options, provider, model });
      return makeBuiltin(resolved);
    },
    async logout(provider?: string): Promise<HubAgent | undefined> {
      const normalized = provider ? normalizeProviderId(provider) : undefined;
      if (provider && !normalized) throw new Error(`Unknown provider "${provider}".`);
      await clearApiKey(configPath(), normalized);
      const current = await loadConfig();
      const resolved = resolveAuth(current, options);
      return resolved.source !== "none" ? makeBuiltin(resolved) : undefined;
    },
  };
  // Whoever opens the page can prompt the agent or save keys, so it isn't offered to other computers.
  const local = ["127.0.0.1", "localhost", "::1"].includes(options.host);
  const hub = local
    ? createAgentHub({
        cwd,
        agents,
        auth: hubAuth,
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
  if (hub) {
    const activeLabel = hub.status().label;
    if (activeLabel) {
      process.stdout.write(
        `Chat: ${activeLabel} answers in the preview's side panel${agents.length > 1 ? `, where you can switch to ${agentList(agents, hub.status().agent)}` : ""}.\n`,
      );
    } else {
      process.stdout.write(
        "Chat: no agent connected yet. Click the agent button in the preview side panel or run `diatomic login`.\n",
      );
    }
  }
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
