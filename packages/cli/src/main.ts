#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { workspaceRoot } from "@diatomic-app/design";
import { HELP, HELP_ALL, parseArgs } from "./args.js";
import { chat } from "./commands/chat.js";
import { doctor } from "./commands/doctor.js";
import { mcp } from "./commands/mcp.js";
import { mocksCommand } from "./commands/mocks.js";
import { importCommand, preview } from "./commands/preview.js";
import { setup } from "./commands/setup.js";
import { status } from "./commands/status.js";
import { clearApiKey, configPath } from "./config.js";
import { loginFlow } from "./login.js";

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return pkg.version as string;
}

async function main(): Promise<number> {
  let options: ReturnType<typeof parseArgs>;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${options.helpAll ? HELP_ALL : HELP}\n`);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }

  const cwd = resolve(options.cwd);
  const root = workspaceRoot(cwd);
  switch (options.command) {
    case "login":
      if (!process.stdin.isTTY) {
        process.stderr.write(
          "diatomic login needs a terminal. Or set ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY.\n",
        );
        return 1;
      }
      return (await loginFlow(options.provider)) ? 0 : 1;
    case "logout":
      process.stdout.write(
        (await clearApiKey(undefined, options.provider))
          ? `Removed ${options.provider ? `${options.provider} ` : ""}credentials from ${configPath()}.\n`
          : "No saved key.\n",
      );
      return 0;
    case "mcp":
      return mcp(options, cwd, root, version());
    case "import":
      return importCommand(cwd, root);
    case "mocks":
      return mocksCommand(cwd, root, {
        ...(options.mockTarget ? { component: options.mockTarget } : {}),
        overwrite: options.overwrite,
        dryRun: options.dryRun,
      });
    case "setup":
      return setup(cwd, options.agent, root, { build: options.build });
    case "doctor":
      return doctor(cwd, {
        port: options.previewPort,
        host: options.host,
        fix: options.fix,
        root,
      });
    case "status":
      return status(cwd, root, {
        port: options.previewPort,
        host: options.host,
        ...(options.provider ? { provider: options.provider } : {}),
        model: options.model,
        modelExplicit: options.modelExplicit,
        ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
      });
    case "preview":
      return preview(options, cwd, root);
    default:
      return chat(options, cwd, root, version());
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exit(1);
  },
);
