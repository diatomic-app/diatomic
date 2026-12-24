/**
 * `diatomic status`: fast local snapshot of which agent/model is connected, which coding agents
 * are configured for this project, what's loaded in the workspace, and whether the preview server
 * is running. Read-only and offline (only probes local preview health).
 */

import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { PROVIDER_PRESETS, type ProviderId } from "@diatomic-app/agent";
import {
  ADAPTERS,
  loadWorkspace,
  previewFile,
  scanContext,
  scanProject,
} from "@diatomic-app/design";
import { type InstalledAgent, installedAgents } from "../agents/registry.js";
import { loadConfig, type ResolvedAuth, resolveAuth } from "../config.js";
import { agentConfigured, probePreview } from "./doctor.js";
import { AGENTS, LABEL } from "./setup.js";

export interface StatusSnapshot {
  project: string;
  hasPackageJson: boolean;
  frameworks: string[];
  projectComponents: number;
  pages: number;
  tokens: number;
  frameWrapper?: string;
  workspaceInitialized: boolean;
  specComponents: number;
  hasBrand: boolean;
  auth: ResolvedAuth;
  savedProviders: ProviderId[];
  codingAgents: string[];
  /** Agents on this computer that the preview's chat can use. */
  previewAgents: Array<{ label: string; version?: string }>;
  preview: { running: boolean; url: string };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export async function collectStatus(
  project: string,
  root: string,
  options: {
    port: number;
    host: string;
    provider?: ProviderId;
    model?: string;
    modelExplicit?: boolean;
    baseUrl?: string;
    configPath?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<StatusSnapshot> {
  const config = await loadConfig(options.configPath);
  const auth = resolveAuth(
    config,
    {
      ...(options.provider ? { provider: options.provider } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.modelExplicit !== undefined ? { modelExplicit: options.modelExplicit } : {}),
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    },
    options.env,
  );
  const savedProviders = new Set<ProviderId>();
  if (config.anthropicApiKey) savedProviders.add("anthropic");
  for (const [k, v] of Object.entries(config.apiKeys ?? {})) {
    if (v) savedProviders.add(k as ProviderId);
  }

  const hasPackageJson = existsSync(join(project, "package.json"));
  let frameworks: string[] = [];
  let projectComponents = 0;
  let pages = 0;
  let tokens = 0;
  let frameWrapper: string | undefined;
  if (hasPackageJson) {
    const [scan, context] = await Promise.all([scanProject(project), scanContext(project)]);
    frameworks = scan.frameworks.filter((f) => ADAPTERS[f].live).map((f) => ADAPTERS[f].label);
    projectComponents = scan.components.length;
    pages = context.pages.length;
    tokens = scan.tokens.length;
    frameWrapper = previewFile(project);
  }

  const workspaceInitialized = existsSync(root);
  let specComponents = 0;
  let hasBrand = false;
  if (workspaceInitialized) {
    hasBrand = existsSync(join(root, "brand.json"));
    try {
      const ws = await loadWorkspace(root);
      specComponents = ws.components.filter((c) => !c.error).length;
    } catch {
      // Partial workspace; still report initialized.
    }
  }

  const codingAgents = AGENTS.filter((a) => agentConfigured(project, a)).map((a) => LABEL[a]);
  const [preview, installed] = await Promise.all([
    probePreview(options.host, options.port),
    installedAgents(options.env),
  ]);

  return {
    project,
    hasPackageJson,
    frameworks,
    projectComponents,
    pages,
    tokens,
    ...(frameWrapper ? { frameWrapper } : {}),
    workspaceInitialized,
    specComponents,
    hasBrand,
    auth,
    savedProviders: [...savedProviders],
    codingAgents,
    previewAgents: installed.map(({ agent, version }: InstalledAgent) => ({
      label: agent.label,
      ...(version ? { version } : {}),
    })),
    preview,
  };
}

export async function status(
  project: string,
  root: string,
  options: {
    port: number;
    host: string;
    provider?: ProviderId;
    model?: string;
    modelExplicit?: boolean;
    baseUrl?: string;
  },
): Promise<number> {
  const s = await collectStatus(project, root, options);
  const out = (line: string) => process.stdout.write(`${line}\n`);
  const dirLabel = relative(process.cwd(), project) || ".";

  out(`Diatomic status (${dirLabel})\n`);

  // Connected chat agent / provider
  if (s.auth.source === "none") {
    out("Chat agent:     not configured (run `diatomic login` or set an API key env var)");
  } else {
    const via = s.auth.source === "env" ? "env" : s.auth.source === "ant" ? "ant auth" : "saved";
    const extra = s.auth.baseUrl ? ` · ${s.auth.baseUrl}` : "";
    out(
      `Chat agent:     ${PROVIDER_PRESETS[s.auth.provider].label} · ${s.auth.model} (${via})${extra}`,
    );
  }
  if (s.savedProviders.length > 1) {
    out(`Saved keys:     ${s.savedProviders.map((p) => PROVIDER_PRESETS[p].label).join(", ")}`);
  }

  // Coding agents wired via MCP
  out(
    `Coding agents:  ${s.codingAgents.length ? s.codingAgents.join(", ") : "none configured (run `diatomic setup`)"}`,
  );

  out(
    `Preview chat:   ${s.previewAgents.length ? s.previewAgents.map((a) => (a.version ? `${a.label} ${a.version}` : a.label)).join(", ") : "no agents installed that it can use"}`,
  );

  // Live preview server
  out(
    `Preview:        ${s.preview.running ? `running at ${s.preview.url}` : `not running (port ${options.port})`}`,
  );

  // Loaded project & workspace
  if (s.hasPackageJson) {
    const fw = s.frameworks.length ? s.frameworks.join(", ") : "no live framework detected";
    out(
      `Project:        ${fw} · ${plural(s.projectComponents, "component")}, ${plural(s.pages, "page")}, ${plural(s.tokens, "token")}`,
    );
    if (s.frameWrapper) out(`Frame wrapper:  ${s.frameWrapper}`);
  } else {
    out("Project:        no package.json in this folder");
  }

  if (s.workspaceInitialized) {
    const parts = [plural(s.specComponents, "saved component")];
    if (s.hasBrand) parts.push("brand guidelines");
    out(`Workspace:      diatomic/ (${parts.join(", ")})`);
  } else {
    out("Workspace:      not initialized (run `diatomic doctor --fix` or `diatomic import`)");
  }

  return 0;
}
