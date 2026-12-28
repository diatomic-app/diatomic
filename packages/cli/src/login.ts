import { createInterface } from "node:readline";
import { PROVIDER_IDS, PROVIDER_PRESETS, type ProviderId } from "@diatomic-app/agent";
import { configPath, loadConfig, looksLikeApiKey, saveConfig } from "./config.js";
import { bold, dim, green, red } from "./render.js";

/** Read one line of normal input. */
export function readLine(question: string): Promise<string> {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (answer) => {
      rl.close();
      done(answer.trim());
    });
  });
}

/** Read one line without echoing it, for secrets. */
export function readSecret(question: string): Promise<string> {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
    let muted = false;
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
      if (!muted) write.call(rl, s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      done(answer.trim());
    });
    muted = true;
  });
}

const KEY_HINT = "API keys must be at least 12 characters with no spaces or line breaks.";

export interface AvailableModel {
  id: string;
  name?: string;
}

export interface FetchModelsResult {
  models: AvailableModel[];
  error?: string;
}

/**
 * Fetch available models from a provider's `/models` endpoint.
 * Never throws; returns `{ models: [], error }` if the request fails.
 */
export async function fetchModels(
  provider: ProviderId,
  baseUrl: string,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchModelsResult> {
  const base = baseUrl.replace(/\/+$/, "");
  const url = provider === "anthropic" ? `${base}/v1/models` : `${base}/models`;
  const headers: Record<string, string> = {};
  if (provider === "anthropic") {
    if (apiKey) headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const response = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      return { models: [], error: `HTTP ${response.status} ${response.statusText}`.trim() };
    }
    const body = (await response.json()) as {
      data?: Array<{ id?: unknown; name?: unknown; display_name?: unknown }>;
    };
    if (!Array.isArray(body?.data)) {
      return { models: [], error: "unexpected response format" };
    }
    const seen = new Set<string>();
    const models: AvailableModel[] = [];
    for (const item of body.data) {
      if (typeof item?.id !== "string" || !item.id.trim()) continue;
      const id = provider === "gemini" ? item.id.trim().replace(/^models\//, "") : item.id.trim();
      if (seen.has(id)) continue;
      seen.add(id);
      const rawName =
        typeof item.display_name === "string"
          ? item.display_name.trim()
          : typeof item.name === "string"
            ? item.name.trim()
            : undefined;
      models.push(rawName && rawName !== id ? { id, name: rawName } : { id });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return { models };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { models: [], error: message };
  }
}

/**
 * Display fetched models (if any) and let the user pick one by number, enter a model ID,
 * or press Enter for `defaultModel`.
 */
export async function pickModel(
  models: AvailableModel[],
  defaultModel: string,
  ask: (question: string) => Promise<string> = readLine,
  fetchError?: string,
  write: (text: string) => void = (text) => process.stdout.write(text),
): Promise<string> {
  if (models.length === 0) {
    if (fetchError) {
      write(`${dim(`Could not fetch models (${fetchError}). Enter a model ID manually.`)}\n`);
    }
    const input = await ask(`Default model (Enter for ${defaultModel}): `);
    return input || defaultModel;
  }

  write(`\n${bold(`Available models (${models.length}):`)}\n\n`);
  const width = String(models.length).length;
  for (const [i, m] of models.entries()) {
    const num = String(i + 1).padStart(width, " ");
    const tags: string[] = [];
    if (m.name) tags.push(m.name);
    if (m.id === defaultModel) tags.push("default");
    const suffix = tags.length > 0 ? `  ${dim(`(${tags.join(" · ")})`)}` : "";
    write(`  ${num}. ${m.id}${suffix}\n`);
  }
  write("\n");

  for (;;) {
    const input = await ask(
      `Choose a model [1-${models.length}] or enter a model ID (Enter for ${defaultModel}): `,
    );
    if (!input) return defaultModel;
    if (/^\d+$/.test(input)) {
      const picked = models[Number(input) - 1];
      if (picked) return picked.id;
      write(red(`Pick a number between 1 and ${models.length}, or enter a model ID.\n`));
      continue;
    }
    return input;
  }
}

async function pickProvider(): Promise<ProviderId | undefined> {
  process.stdout.write(`
${bold("Connect Diatomic to a model provider")}

  1. ${bold("Claude (Anthropic)")}          ${dim("ANTHROPIC_API_KEY")}
  2. ${bold("OpenRouter")}                  ${dim("OPENROUTER_API_KEY (Claude, GPT, Gemini, DeepSeek…)")}
  3. ${bold("OpenAI")}                      ${dim("OPENAI_API_KEY")}
  4. ${bold("Google Gemini")}               ${dim("GEMINI_API_KEY")}
  5. ${bold("Custom (OpenAI-compatible)")}  ${dim("Ollama, LiteLLM, Groq, etc.")}

`);
  const choice = await readLine("Choose a provider [1-5] (default 1): ");
  if (
    !choice ||
    choice === "1" ||
    choice.toLowerCase() === "claude" ||
    choice.toLowerCase() === "anthropic"
  ) {
    return "anthropic";
  }
  const index = Number(choice) - 1;
  if (Number.isInteger(index) && index >= 0 && index < PROVIDER_IDS.length) {
    return PROVIDER_IDS[index];
  }
  const lower = choice.toLowerCase();
  if (lower === "google") return "gemini";
  if (PROVIDER_IDS.includes(lower as ProviderId)) return lower as ProviderId;
  process.stdout.write(red(`Unknown provider "${choice}". Run \`diatomic login\` to try again.\n`));
  return undefined;
}

/**
 * Walk a user through connecting Diatomic to Claude, OpenRouter, OpenAI, Google Gemini,
 * or a custom OpenAI-compatible endpoint.
 */
export async function loginFlow(initialProvider?: ProviderId): Promise<boolean> {
  const provider = initialProvider ?? (await pickProvider());
  if (!provider) return false;

  const preset = PROVIDER_PRESETS[provider];
  const config = await loadConfig();

  if (provider === "custom") {
    process.stdout.write(`
${bold(`Connect Diatomic to ${preset.label}`)}

Point Diatomic at any OpenAI-compatible \`/chat/completions\` endpoint (Ollama, LiteLLM, Groq, etc.).
`);
    const baseInput = await readLine(`Base URL (default ${preset.baseUrl}): `);
    const baseUrl = (baseInput || preset.baseUrl).replace(/\/+$/, "");
    const key = await readSecret("API key (press Enter if none required): ");

    process.stdout.write(dim("Fetching available models…\n"));
    const defaultModel =
      config.provider === "custom" && config.model ? config.model : preset.defaultModel;
    const { models, error } = await fetchModels("custom", baseUrl, key || undefined);
    const model = await pickModel(models, defaultModel, readLine, error);

    const apiKeys = { ...config.apiKeys };
    if (key) apiKeys.custom = key;
    else delete apiKeys.custom;

    await saveConfig({
      ...config,
      provider: "custom",
      baseUrl,
      model,
      ...(Object.keys(apiKeys).length > 0 ? { apiKeys } : {}),
    });
    process.stdout.write(
      `${green("✓")} Saved ${bold(model)} at ${dim(baseUrl)} in ${dim(configPath())}\n  Run ${bold("diatomic logout")} to remove it.\n\n`,
    );
    return true;
  }

  process.stdout.write(`
${bold(`Connect Diatomic to ${preset.label}`)}

  1. Open ${bold(preset.keyUrl ?? preset.baseUrl)} and create an API key.
  2. Copy it and paste it below. It won't show as you paste.
${provider === "anthropic" ? `\n${dim("Already use the `ant` CLI? Press Enter to skip and run `ant auth login` instead.")}\n` : ""}
`);

  for (let attempt = 0; attempt < 3; attempt++) {
    const key = await readSecret(`${preset.label} API key: `);
    if (!key) {
      process.stdout.write(dim("Skipped. Run `diatomic login` any time.\n"));
      return false;
    }
    if (!looksLikeApiKey(key, provider)) {
      process.stdout.write(red(`That doesn't look right. ${KEY_HINT} Try again.\n`));
      continue;
    }

    process.stdout.write(dim("Fetching available models…\n"));
    const defaultModel =
      config.provider === provider && config.model ? config.model : preset.defaultModel;
    const { models, error } = await fetchModels(provider, preset.baseUrl, key);
    const model = await pickModel(models, defaultModel, readLine, error);

    const apiKeys = { ...config.apiKeys, [provider]: key };
    await saveConfig({
      ...config,
      provider,
      model,
      apiKeys,
      ...(provider === "anthropic" ? { anthropicApiKey: key } : {}),
    });
    process.stdout.write(
      `${green("✓")} Saved ${bold(preset.label)} (${dim(model)}). Only your user account can read it: ${dim(configPath())}\n  Run ${bold("diatomic logout")} to remove it.\n\n`,
    );
    return true;
  }
  return false;
}
