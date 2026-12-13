import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface DiatomicConfig {
  anthropicApiKey?: string;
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

/** Save the config readable by the current user only, since it can hold an API key. */
export async function saveConfig(config: DiatomicConfig, path = configPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function clearApiKey(path = configPath()): Promise<boolean> {
  const config = await loadConfig(path);
  if (!config.anthropicApiKey) return false;
  delete config.anthropicApiKey;
  if (Object.keys(config).length === 0) await rm(path, { force: true });
  else await saveConfig(config, path);
  return true;
}

export function looksLikeApiKey(key: string): boolean {
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key.trim());
}

/**
 * Where Diatomic will get Anthropic credentials from, in the SDK's own order, with the saved key
 * added after the environment. "none" means the first run needs setup.
 */
export function credentialSource(
  config: DiatomicConfig,
  env: NodeJS.ProcessEnv = process.env,
): "env" | "saved" | "ant" | "none" {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return "env";
  if (config.anthropicApiKey) return "saved";
  const antDir = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "anthropic");
  if (env.ANTHROPIC_PROFILE || existsSync(antDir)) return "ant";
  return "none";
}
