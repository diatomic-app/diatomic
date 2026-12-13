#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  Agent,
  AnthropicProvider,
  createDefaultTools,
  createDesignTools,
  defaultSystemPrompt,
} from "@diatomic-app/agent";
import {
  describeScan,
  type ImportResult,
  importProject,
  setupWorkspace,
  workspaceRoot,
} from "@diatomic-app/design";
import { serveHttp, serveStdio } from "@diatomic-app/mcp";
import { createApprover } from "./approval.js";
import { HELP, parseArgs } from "./args.js";
import { clearApiKey, configPath, credentialSource, loadConfig } from "./config.js";
import { loginFlow } from "./login.js";
import { createPreviewManager, workspaceExists } from "./preview.js";
import { bold, cyan, dim, Renderer, red, summarizeArgs, usageLine } from "./render.js";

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
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }

  const cwd = resolve(options.cwd);

  if (options.command === "login") {
    if (!process.stdin.isTTY) {
      process.stderr.write("diatomic login needs a terminal. Or set ANTHROPIC_API_KEY instead.\n");
      return 1;
    }
    return (await loginFlow()) ? 0 : 1;
  }
  if (options.command === "logout") {
    const removed = await clearApiKey();
    process.stdout.write(
      removed ? `Removed the saved key from ${configPath()}.\n` : "No saved key to remove.\n",
    );
    return 0;
  }

  // MCP over HTTP: only the design tools, since anyone who can reach the URL can call them.
  if (options.command === "mcp" && options.http) {
    const server = await serveHttp({
      version: version(),
      tools: createDesignTools(),
      port: options.port,
      host: options.host,
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : options.port;
    process.stderr.write(`Diatomic MCP server at http://${options.host}:${port}/mcp\n`);
    await new Promise<void>((done) => {
      const stop = () => server.close(() => done());
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }

  const root = workspaceRoot(cwd);

  if (options.command === "import") {
    const result = await importProject(cwd, root, { overwrite: options.overwrite });
    process.stdout.write(`${describeImport(result)}\nRun \`diatomic preview\` to see them.\n`);
    return 0;
  }

  if (options.command === "preview") {
    const setup = await setupWorkspace(cwd, root);
    if (setup.imported) process.stdout.write(`${describeImport(setup.imported)}\n`);
    else if (setup.created)
      process.stdout.write(
        `Found no design tokens or components here, so created ${root} with a starter theme and components.\n`,
      );
    const preview = createPreviewManager({
      root,
      port: options.previewPort,
      host: options.host,
      open: options.open,
      log: (line) => process.stdout.write(`${line}\n`),
    });
    await preview.ensure();
    if (!preview.url()) return 1;
    process.stdout.write(
      dim(
        "Edit files in diatomic/ (or let the agent do it) and the page updates. Ctrl+C to stop.\n",
      ),
    );
    await new Promise<void>((done) => {
      process.once("SIGINT", done);
      process.once("SIGTERM", done);
    });
    await preview.close();
    return 0;
  }

  // MCP server mode: stdout carries the protocol, so nothing else may print to it.
  if (options.command === "mcp") {
    const preview = createPreviewManager({
      root,
      port: options.previewPort,
      host: "127.0.0.1",
      open: false,
      log: (line) => process.stderr.write(`${line}\n`),
    });
    if (options.preview && workspaceExists(root)) await preview.ensure();
    const design = {
      workspace: root,
      projectRoot: cwd,
      previewUrl: preview.url,
      ...(options.preview ? { onWorkspaceChange: preview.ensure } : {}),
    };
    await serveStdio({
      version: version(),
      tools: options.withFileTools
        ? createDefaultTools({ cwd, allowOutsideCwd: options.allowOutsideCwd, ...design })
        : createDesignTools(design),
    });
    await preview.close();
    return 0;
  }

  // First run: no credentials anywhere, so walk the user through it before anything else.
  let config = await loadConfig();
  if (credentialSource(config) === "none") {
    if (!process.stdin.isTTY || !(await loginFlow())) {
      process.stderr.write(
        "Diatomic needs an Anthropic API key. Run `diatomic login`, or set ANTHROPIC_API_KEY.\n",
      );
      return 1;
    }
    config = await loadConfig();
  }
  const savedKey = credentialSource(config) === "saved" ? config.anthropicApiKey : undefined;

  const preview = createPreviewManager({
    root,
    port: options.previewPort,
    host: "127.0.0.1",
    open: options.open && process.stdout.isTTY === true && options.prompt === undefined,
    log: (line) => process.stdout.write(`${cyan(line)}\n`),
  });
  if (options.preview && options.prompt === undefined && workspaceExists(root))
    await preview.ensure();
  const tools = createDefaultTools({
    cwd,
    allowOutsideCwd: options.allowOutsideCwd,
    workspace: root,
    projectRoot: cwd,
    previewUrl: preview.url,
    ...(options.preview ? { onWorkspaceChange: preview.ensure } : {}),
  });
  const provider = new AnthropicProvider({
    model: options.model,
    effort: options.effort,
    ...(savedKey ? { apiKey: savedKey } : {}),
  });
  const describe = ({ tool, args }: { tool: { name: string }; args: unknown }) =>
    `${tool.name} ${summarizeArgs(args)}`;
  const renderer = new Renderer();

  // One-shot mode: run the prompt, print the answer, exit.
  if (options.prompt !== undefined) {
    const agent = new Agent({
      provider,
      tools,
      systemPrompt: defaultSystemPrompt({ cwd, tools }),
      beforeToolCall: createApprover({ yolo: options.yolo, describe }),
    });
    agent.subscribe(renderer.handle);
    process.on("SIGINT", () => agent.abort());
    const final = await agent.prompt(options.prompt);
    process.stderr.write(`${dim(usageLine(agent.messages))}\n`);
    return final && final.stopReason !== "error" && final.stopReason !== "aborted" ? 0 : 1;
  }

  // Chat mode.
  const interactive = process.stdin.isTTY === true;
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: interactive,
  });

  // Lines go to whoever waits for one (the prompt loop or an approval question). In a terminal,
  // a line typed while the agent works, with nobody waiting, steers the agent instead. Piped
  // input is always handled line by line, in order.
  const queued: string[] = [];
  let waiter: ((line: string | undefined) => void) | undefined;
  let closed = false;
  let agent: Agent | undefined;
  const nextLine = (): Promise<string | undefined> => {
    if (queued.length > 0) return Promise.resolve(queued.shift());
    if (closed) return Promise.resolve(undefined);
    return new Promise((done) => {
      waiter = done;
    });
  };
  const deliver = (line: string | undefined) => {
    const done = waiter;
    waiter = undefined;
    done?.(line);
  };
  rl.on("line", (line) => {
    if (waiter) deliver(line);
    else if (interactive && agent?.isRunning) {
      if (line.trim()) {
        agent.steer(line.trim());
        process.stdout.write(dim("(noted: sent to the agent before its next step)\n"));
      }
    } else queued.push(line);
  });
  rl.on("close", () => {
    closed = true;
    deliver(undefined);
  });

  let asking = false;
  const ask = async (question: string) => {
    process.stdout.write(`${question}\n`);
    rl.setPrompt(cyan("? "));
    rl.prompt();
    asking = true;
    try {
      return (await nextLine()) ?? "n";
    } finally {
      asking = false;
    }
  };

  agent = new Agent({
    provider,
    tools,
    systemPrompt: defaultSystemPrompt({ cwd, tools }),
    beforeToolCall: createApprover({ yolo: options.yolo, ask, describe }),
  });
  agent.subscribe(renderer.handle);
  const chat = agent;

  process.stdout.write(
    `${bold("Diatomic")} ${dim(`v${version()} · ${provider.model} · effort ${options.effort} · ${cwd}`)}\n`,
  );
  process.stdout.write(
    dim(
      options.yolo
        ? "write, edit and bash run without asking (--yolo).\n"
        : "I'll ask before I write files or run commands. /help for commands.\n",
    ),
  );

  let lastInterrupt = 0;
  rl.on("SIGINT", () => {
    if (asking) deliver("n");
    if (chat.isRunning) {
      chat.abort();
      return;
    }
    const now = Date.now();
    if (now - lastInterrupt < 2000) rl.close();
    else {
      lastInterrupt = now;
      process.stdout.write(dim("\n(press Ctrl+C again to quit)\n"));
      rl.prompt();
    }
  });

  while (true) {
    rl.setPrompt(bold("› "));
    rl.prompt();
    const raw = await nextLine();
    if (raw === undefined) break;
    const line = raw.trim();
    if (!interactive && line) process.stdout.write(`${line}\n`);
    if (!line) continue;
    if (line === "/exit" || line === "/quit") break;
    if (line === "/help") {
      process.stdout.write(`${HELP}\n`);
      continue;
    }
    if (line === "/reset") {
      chat.reset();
      process.stdout.write(dim("Started a new conversation.\n"));
      continue;
    }
    try {
      await chat.prompt(line);
      process.stdout.write(`${dim(usageLine(chat.messages))}\n`);
    } catch (error) {
      process.stdout.write(`${red((error as Error).message)}\n`);
    }
  }
  rl.close();
  process.stdout.write("\n");
  return 0;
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

function describeImport(result: ImportResult): string {
  const kept = result.kept.length > 0 ? ` Kept your own specs for ${result.kept.join(", ")}.` : "";
  return `${describeScan(result.scan)}\nWrote the theme and ${result.saved.length} component specs to diatomic/.${kept}`;
}
