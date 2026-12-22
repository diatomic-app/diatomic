import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PROVIDER_IDS, PROVIDER_PRESETS, type ProviderId } from "@diatomic-app/agent";
import type { SavedChoice } from "./agents/hub.js";

export interface DiatomicConfig {
  /** Active default provider saved by `diatomic login`. */
  provider?: ProviderId;
  /** Optional default model saved by `diatomic login`. */
  model?: string;
  /** Custom OpenAI-compatible base URL (used with provider "custom"). */
  baseUrl?: string;
  /** Legacy Anthropic key field kept for backwards compatibility. */
  anthropicApiKey?: string;
  /** Saved API keys keyed by provider id. */
  apiKeys?: Partial<Record<ProviderId, string>>;
  /** The agent, model and effort chosen in the preview's chat. */
  previewChat?: SavedChoice;
}

export interface ResolvedAuth {
  provider: ProviderId;
  source: "env" | "saved" | "ant" | "none";
  apiKey?: string;
  baseUrl: string;
  model: string;
}

/** Normalize user-supplied provider names (accepts "claude" as an alias for "anthropic"). */
export function normalizeProviderId(value: string | undefined): ProviderId | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (v === "claude") return "anthropic";
  if (v === "google") return "gemini";
  return PROVIDER_IDS.includes(v as ProviderId) ? (v as ProviderId) : undefined;
}

/** ~/.config/diatomic/config.json, or under $XDG_CONFIG_HOME. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "diatomic", "config.json");
}

export async function loadConfig(path = configPath()): Promise<DiatomicConfig> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as DiatomicConfig;
  } catch {
    return {};
  }
}

/** Save the config readable by the current user only, since it can hold API keys. */
export async function saveConfig(config: DiatomicConfig, path = configPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

/** Remove saved credentials (one provider, or all saved keys when provider is omitted). */
export async function clearApiKey(path = configPath(), provider?: ProviderId): Promise<boolean> {
  const config = await loadConfig(path);
  let removed = false;

  if (provider) {
    if (provider === "anthropic" && config.anthropicApiKey) {
      delete config.anthropicApiKey;
      removed = true;
    }
    if (config.apiKeys && provider in config.apiKeys) {
      delete config.apiKeys[provider];
      removed = true;
    }
    if (config.provider === provider) {
      delete config.provider;
      delete config.model;
      if (provider === "custom") delete config.baseUrl;
      removed = true;
    }
    if (config.apiKeys && Object.keys(config.apiKeys).length === 0) delete config.apiKeys;
  } else {
    if (
      config.anthropicApiKey ||
      (config.apiKeys && Object.keys(config.apiKeys).length > 0) ||
      config.provider ||
      config.baseUrl ||
      config.model
    ) {
      delete config.anthropicApiKey;
      delete config.apiKeys;
      delete config.provider;
      delete config.model;
      delete config.baseUrl;
      removed = true;
    }
  }

  if (!removed) return false;
  if (Object.keys(config).length === 0) await rm(path, { force: true });
  else await saveConfig(config, path);
  return true;
}

/**
 * Basic sanity and security check for an API key: rejects empty strings, whitespace, and ASCII
 * control characters (which would corrupt HTTP headers), without locking out new provider key
 * prefixes — the provider's own API validates the key.
 */
export function looksLikeApiKey(key: string, provider: ProviderId = "anthropic"): boolean {
  const trimmed = key.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  if (provider === "custom") return true;
  return trimmed.length >= 12;
}

function envKeyFor(provider: ProviderId, env: NodeJS.ProcessEnv): string | undefined {
  for (const name of PROVIDER_PRESETS[provider].envVars) {
    const val = env[name]?.trim();
    if (val) return val;
  }
  return undefined;
}

function savedKeyFor(config: DiatomicConfig, provider: ProviderId): string | undefined {
  const fromMap = config.apiKeys?.[provider]?.trim();
  if (fromMap) return fromMap;
  if (provider === "anthropic" && config.anthropicApiKey?.trim()) {
    return config.anthropicApiKey.trim();
  }
  return undefined;
}

function hasAntProfile(env: NodeJS.ProcessEnv): boolean {
  const antDir = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "anthropic");
  return Boolean(env.ANTHROPIC_PROFILE || existsSync(antDir));
}

function detectEnvProvider(env: NodeJS.ProcessEnv): ProviderId | undefined {
  for (const id of ["anthropic", "openrouter", "openai", "gemini"] as const) {
    if (envKeyFor(id, env)) return id;
  }
  if (env.DIATOMIC_BASE_URL?.trim()) return "custom";
  return undefined;
}

function detectSavedProvider(config: DiatomicConfig): ProviderId | undefined {
  if (config.provider) {
    if (
      savedKeyFor(config, config.provider) ||
      (config.provider === "custom" && config.baseUrl?.trim())
    ) {
      return config.provider;
    }
  }
  for (const id of PROVIDER_IDS) {
    if (savedKeyFor(config, id)) return id;
  }
  if (config.baseUrl?.trim()) return "custom";
  return undefined;
}

/**
 * Resolve the active provider, credential source, API key, base URL, and model.
 * Explicit CLI/env provider wins; otherwise saved default provider, then environment variables,
 * then any saved key, then an `ant` CLI profile.
 */
export function resolveAuth(
  config: DiatomicConfig,
  overrides: {
    provider?: ProviderId;
    model?: string;
    modelExplicit?: boolean;
    baseUrl?: string;
  } = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedAuth {
  const envProvider = normalizeProviderId(env.DIATOMIC_PROVIDER);
  const explicitProvider = overrides.provider ?? envProvider;
  const provider: ProviderId =
    explicitProvider ??
    (config.provider &&
    (envKeyFor(config.provider, env) ||
      savedKeyFor(config, config.provider) ||
      (config.provider === "custom" &&
        (overrides.baseUrl || env.DIATOMIC_BASE_URL || config.baseUrl)))
      ? config.provider
      : undefined) ??
    detectEnvProvider(env) ??
    detectSavedProvider(config) ??
    (hasAntProfile(env) ? "anthropic" : "anthropic");

  const preset = PROVIDER_PRESETS[provider];
  const envKey = envKeyFor(provider, env);
  const savedKey = savedKeyFor(config, provider);
  const baseUrl =
    overrides.baseUrl?.trim() ||
    (provider === "custom" ? env.DIATOMIC_BASE_URL?.trim() : undefined) ||
    (config.provider === provider || provider === "custom" ? config.baseUrl?.trim() : undefined) ||
    preset.baseUrl;

  let source: ResolvedAuth["source"] = "none";
  let apiKey: string | undefined;
  if (envKey) {
    source = "env";
    apiKey = envKey;
  } else if (savedKey) {
    source = "saved";
    apiKey = savedKey;
  } else if (provider === "anthropic" && hasAntProfile(env)) {
    source = "ant";
  } else if (
    provider === "custom" &&
    (overrides.baseUrl?.trim() || env.DIATOMIC_BASE_URL?.trim() || config.baseUrl?.trim())
  ) {
    // Local OpenAI-compatible servers (e.g. Ollama) often don't require an API key.
    source = overrides.baseUrl?.trim() || env.DIATOMIC_BASE_URL?.trim() ? "env" : "saved";
  }

  const model =
    (overrides.modelExplicit ? overrides.model : undefined) ||
    env.DIATOMIC_MODEL?.trim() ||
    (config.provider === provider && config.model?.trim() ? config.model.trim() : undefined) ||
    preset.defaultModel;

  return { provider, source, ...(apiKey ? { apiKey } : {}), baseUrl, model };
}

/**
 * Where Diatomic will get credentials from for the active provider. "none" means first-run setup
 * is needed.
 */
export function credentialSource(
  config: DiatomicConfig,
  env: NodeJS.ProcessEnv = process.env,
): "env" | "saved" | "ant" | "none" {
  return resolveAuth(config, {}, env).source;
}
