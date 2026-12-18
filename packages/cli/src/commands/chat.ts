import { createInterface } from "node:readline";
import {
  Agent,
  type AgentEvent,
  AnthropicProvider,
  createDefaultTools,
  defaultSystemPrompt,
  type ModelProvider,
  OpenAICompatibleProvider,
} from "@diatomic-app/agent";
import { createApprover } from "../approval.js";
import { type CliOptions, HELP } from "../args.js";
import { loadConfig, resolveAuth } from "../config.js";
import { loginFlow } from "../login.js";
import { createPreviewManager, workspaceExists } from "../preview.js";
import { bold, cyan, dim, Renderer, red, summarizeArgs, usageLine } from "../render.js";

/** `diatomic` and `diatomic "<prompt>"`: a chat in the terminal, or one prompt and exit. */
export async function chat(
  options: CliOptions,
  cwd: string,
  root: string,
  version: string,
): Promise<number> {
  // First run: no credentials anywhere, so walk the user through it before anything else.
  let config = await loadConfig();
  let auth = resolveAuth(config, options);
  if (auth.source === "none") {
    if (!process.stdin.isTTY || !(await loginFlow(options.provider))) {
      process.stderr.write(
        "Diatomic needs an API key. Run `diatomic login`, or set ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY.\n",
      );
      return 1;
    }
    config = await loadConfig();
    auth = resolveAuth(config, options);
  }

  let agent: Agent | undefined;
  let closed = false;
  let runningPreviewPrompt = false;
  let rlRef: ReturnType<typeof createInterface> | undefined;
  const preview = createPreviewManager({
    root,
    port: options.previewPort,
    host: "127.0.0.1",
    open: options.open && process.stdout.isTTY === true && options.prompt === undefined,
    log: (line) => process.stdout.write(`${cyan(line)}\n`),
    ...(options.prompt === undefined
      ? {
          agentStatus: () => ({
            connected: Boolean(agent) && !closed,
            busy: Boolean(agent?.isRunning || runningPreviewPrompt),
          }),
          onPrompt: async ({ prompt }) => {
            if (!agent || closed) return;
            if (agent.isRunning) {
              agent.steer(prompt);
              process.stdout.write(dim("\n(from preview: steered the running agent)\n"));
              return;
            }
            runningPreviewPrompt = true;
            preview.setAgentStatus({ connected: true, busy: true });
            process.stdout.write(`\n${bold("›")} ${prompt}\n`);
            try {
              await agent.prompt(prompt);
              process.stdout.write(`${dim(usageLine(agent.messages))}\n`);
            } catch (error) {
              process.stdout.write(`${red((error as Error).message)}\n`);
            } finally {
              runningPreviewPrompt = false;
              preview.setAgentStatus({ connected: !closed, busy: false });
              if (!closed && rlRef) {
                rlRef.setPrompt(bold("› "));
                rlRef.prompt();
              }
            }
          },
        }
      : {}),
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
  const provider: ModelProvider =
    auth.provider === "anthropic"
      ? new AnthropicProvider({
          model: auth.model,
          effort: options.effort,
          ...(auth.source === "saved" && auth.apiKey ? { apiKey: auth.apiKey } : {}),
        })
      : new OpenAICompatibleProvider({
          name: auth.provider,
          baseUrl: auth.baseUrl,
          model: auth.model,
          ...(auth.apiKey ? { apiKey: auth.apiKey } : {}),
        });
  // The preview lights up the frames the agent is changing, while it changes them.
  const running = new Map<string, { tool: string; args: unknown }>();
  const showActivity = (event: AgentEvent) => {
    if (event.type === "agent_start") {
      preview.setAgentStatus({ connected: true, busy: true });
    } else if (event.type === "agent_end") {
      preview.setAgentStatus({ connected: !closed, busy: false });
    } else if (event.type === "tool_execution_start") {
      running.set(event.toolCallId, { tool: event.toolName, args: event.args });
      preview.activity({ tool: event.toolName, args: event.args, done: false });
    } else if (event.type === "tool_execution_end") {
      const call = running.get(event.toolCallId);
      running.delete(event.toolCallId);
      if (call) preview.activity({ ...call, done: true });
    }
  };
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
  rlRef = rl;

  // Lines go to whoever waits for one (the prompt loop or an approval question). In a terminal,
  // a line typed while the agent works, with nobody waiting, steers the agent instead. Piped
  // input is always handled line by line, in order.
  const queued: string[] = [];
  let waiter: ((line: string | undefined) => void) | undefined;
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
  agent.subscribe(showActivity);
  preview.setAgentStatus({ connected: true, busy: false });
  const chat = agent;

  const home = process.env.HOME;
  const where = home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd;
  process.stdout.write(
    `${bold("diatomic")} ${dim(`${version} · ${provider.name} · ${provider.model} · ${where}${options.yolo ? " · yolo" : ""} · /help`)}\n`,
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
  preview.setAgentStatus({ connected: false });
  await preview.close();
  process.stdout.write("\n");
  return 0;
}
