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

const KEY_HINT: Record<ProviderId, string> = {
  anthropic: "Anthropic API keys start with sk-ant-.",
  openrouter: "OpenRouter API keys start with sk-or-v1-.",
  openai: "OpenAI API keys start with sk-.",
  gemini: "Google Gemini API keys start with AIza or AQ. (e.g. AQ.Ab...).",
  custom: "Enter a non-empty API key (or press Enter to skip for local servers).",
};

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
    const modelInput = await readLine(`Model ID (default ${preset.defaultModel}): `);
    const model = modelInput || preset.defaultModel;
    const key = await readSecret("API key (press Enter if none required): ");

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
      process.stdout.write(red(`That doesn't look right. ${KEY_HINT[provider]} Try again.\n`));
      continue;
    }

    const defaultModel =
      config.provider === provider && config.model ? config.model : preset.defaultModel;
    const modelInput = await readLine(`Default model (Enter for ${defaultModel}): `);
    const model = modelInput || defaultModel;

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
