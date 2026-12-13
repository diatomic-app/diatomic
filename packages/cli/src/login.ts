import { createInterface } from "node:readline";
import { configPath, loadConfig, looksLikeApiKey, saveConfig } from "./config.js";
import { bold, dim, green, red } from "./render.js";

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

/**
 * Walk a first-time user through getting and saving an Anthropic API key. Written for people who
 * have never used a terminal tool before: no jargon, one step at a time.
 */
export async function loginFlow(): Promise<boolean> {
  process.stdout.write(`
${bold("Connect Diatomic to Claude")}

Diatomic uses Claude, Anthropic's AI model, and needs an API key to talk to it.
Usage is billed to your Anthropic account.

  1. Open ${bold("https://platform.claude.com/keys/api-keys")} and sign in (or create an account).
  2. Select "Create key", name it "Diatomic", and copy it. It's only shown once.
  3. Paste it below. It won't show as you paste.

${dim("Already use the `ant` CLI? Press Enter to skip and run `ant auth login` instead.")}
`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const key = await readSecret("API key: ");
    if (!key) {
      process.stdout.write(dim("Skipped. Run `diatomic login` any time.\n"));
      return false;
    }
    if (!looksLikeApiKey(key)) {
      process.stdout.write(
        red("That doesn't look like an Anthropic API key (they start with sk-ant-). Try again.\n"),
      );
      continue;
    }
    const config = await loadConfig();
    await saveConfig({ ...config, anthropicApiKey: key });
    process.stdout.write(
      `${green("✓")} Saved. Only your user account can read it: ${dim(configPath())}\n  Run ${bold("diatomic logout")} to remove it.\n\n`,
    );
    return true;
  }
  return false;
}
