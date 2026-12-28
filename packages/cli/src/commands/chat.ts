import { createInterface } from "node:readline";
import {
  Agent,
  type AgentEvent,
  createDefaultTools,
  defaultSystemPrompt,
  withToolSearch,
} from "@diatomic-app/agent";
import { createProvider } from "../agents/builtin.js";
import { createApprover } from "../approval.js";
import { type CliOptions, HELP } from "../args.js";
import { loadConfig, resolveAuth } from "../config.js";
import { appendHistory, loadHistory } from "../history.js";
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
  let msgSeq = 0;
  const nextId = (prefix: string) => `${prefix}-${Date.now()}-${++msgSeq}`;
  const pushUserMessage = (text: string) => {
    preview.pushChat({
      id: nextId("u"),
      role: "user",
      text,
      status: "done",
      createdAt: new Date().toISOString(),
    });
  };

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
            canStop: Boolean(agent?.isRunning),
          }),
          onStop: () => agent?.abort(),
          onPrompt: async ({ prompt, shown, name, fresh }) => {
            if (!agent || closed) return;
            // A comment starts a new conversation, unless there's one to steer.
            if (fresh && !agent.isRunning && !runningPreviewPrompt) {
              agent.reset();
              preview.pushChat({
                id: nextId("n"),
                role: "note",
                text: name ? `New chat about ${name}` : "New chat",
                fresh: true,
                createdAt: new Date().toISOString(),
              });
            }
            pushUserMessage(shown ?? prompt);
            void appendHistory(prompt).catch(() => {});
            if (agent.isRunning) {
              agent.steer(prompt);
              process.stdout.write(dim("\n(from preview: steered the running agent)\n"));
              return;
            }
            runningPreviewPrompt = true;
            preview.setAgentStatus({ connected: true, busy: true, label: "Thinking…" });
            process.stdout.write(`\n${bold("›")} ${prompt}\n`);
            try {
              await agent.prompt(prompt);
              process.stdout.write(`${dim(usageLine(agent.messages))}\n`);
            } catch (error) {
              const msg = (error as Error).message;
              preview.pushChat({
                id: nextId("e"),
                role: "assistant",
                text: msg,
                status: "error",
                createdAt: new Date().toISOString(),
              });
              process.stdout.write(`${red(msg)}\n`);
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
  const tools = withToolSearch(
    createDefaultTools({
      cwd,
      allowOutsideCwd: options.allowOutsideCwd,
      workspace: root,
      projectRoot: cwd,
      previewUrl: preview.url,
      ...(options.preview ? { onWorkspaceChange: preview.ensure, onFocus: preview.focus } : {}),
    }),
  );
  const provider = createProvider(auth, auth.model, options.effort);
  // The preview lights up the frames the agent is changing and streams the live chat transcript.
  const running = new Map<string, { tool: string; args: unknown }>();
  let assistantId = "";
  let assistantText = "";
  let assistantAt = "";
  const showActivity = (event: AgentEvent) => {
    if (event.type === "agent_start") {
      preview.setAgentStatus({ connected: true, busy: true, label: "Thinking…" });
    } else if (event.type === "turn_start") {
      assistantId = "";
      assistantText = "";
      assistantAt = "";
      preview.setAgentStatus({ connected: true, busy: true, label: "Thinking…" });
    } else if (event.type === "message_update") {
      if (event.event.type === "text_delta") {
        if (!assistantId) {
          assistantId = nextId("a");
          assistantAt = new Date().toISOString();
        }
        assistantText += event.event.delta;
        preview.setAgentStatus({ connected: true, busy: true, label: "Responding…" });
        preview.pushChat({
          id: assistantId,
          role: "assistant",
          text: assistantText,
          status: "streaming",
          createdAt: assistantAt,
        });
      } else if (event.event.type === "toolcall_start") {
        preview.setAgentStatus({
          connected: true,
          busy: true,
          label: `Preparing ${event.event.name}…`,
        });
      }
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      const text = event.message.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("");
      const isErr = event.message.stopReason === "error";
      const finalText = isErr
        ? (event.message.errorMessage ?? "Request failed")
        : text || assistantText;
      if (finalText || assistantId) {
        preview.pushChat({
          id: assistantId || nextId("a"),
          role: "assistant",
          text: finalText,
          status: isErr ? "error" : "done",
          createdAt: assistantAt || new Date().toISOString(),
        });
      }
      assistantId = "";
      assistantText = "";
    } else if (event.type === "tool_execution_start") {
      running.set(event.toolCallId, { tool: event.toolName, args: event.args });
      preview.activity({ tool: event.toolName, args: event.args, done: false });
      preview.setAgentStatus({
        connected: true,
        busy: true,
        label: `Running ${event.toolName}…`,
      });
      preview.pushChat({
        id: event.toolCallId,
        role: "tool",
        tool: event.toolName,
        text: summarizeArgs(event.args),
        status: "streaming",
        createdAt: new Date().toISOString(),
      });
    } else if (event.type === "tool_execution_end") {
      const call = running.get(event.toolCallId);
      running.delete(event.toolCallId);
      if (call) {
        preview.activity({ ...call, done: true });
        preview.pushChat({
          id: event.toolCallId,
          role: "tool",
          tool: call.tool,
          text: summarizeArgs(call.args),
          status: event.isError ? "error" : "done",
          createdAt: new Date().toISOString(),
        });
      }
    } else if (event.type === "agent_end") {
      preview.setAgentStatus({ connected: !closed, busy: false });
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
    process.on("SIGINT", () => {
      renderer.stopSpinner();
      agent.abort();
    });
    const final = await agent.prompt(options.prompt);
    renderer.stopSpinner();
    process.stderr.write(`${dim(usageLine(agent.messages))}\n`);
    return final && final.stopReason !== "error" && final.stopReason !== "aborted" ? 0 : 1;
  }

  // Chat mode.
  const interactive = process.stdin.isTTY === true;
  const savedHistory = interactive ? await loadHistory() : [];
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: interactive,
    ...(savedHistory.length ? { history: savedHistory } : {}),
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
        pushUserMessage(line.trim());
        void appendHistory(line.trim()).catch(() => {});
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
    renderer.stopSpinner();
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
    renderer.stopSpinner();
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
    if (line === "/history") {
      const turns = chat.messages.filter((m) => m.role === "user" || m.role === "assistant");
      if (!turns.length) {
        process.stdout.write(dim("No messages in this conversation yet.\n"));
      } else {
        for (const [i, m] of turns.entries()) {
          const text =
            m.role === "user"
              ? typeof m.content === "string"
                ? m.content
                : m.content.map((c) => c.text).join(" ")
              : m.content
                  .filter((b): b is { type: "text"; text: string } => b.type === "text")
                  .map((b) => b.text)
                  .join(" ");
          const flat = text.replace(/\s+/g, " ").trim();
          const summary = flat.length > 100 ? `${flat.slice(0, 99)}…` : flat || "(tool call)";
          const tag = m.role === "user" ? bold("you") : cyan("agent");
          process.stdout.write(`${dim(`${i + 1}.`)} ${tag}: ${summary}\n`);
        }
      }
      continue;
    }
    if (line === "/reset") {
      chat.reset();
      preview.clearChat();
      process.stdout.write(dim("Started a new conversation.\n"));
      continue;
    }
    pushUserMessage(line);
    void appendHistory(line).catch(() => {});
    try {
      await chat.prompt(line);
      renderer.stopSpinner();
      process.stdout.write(`${dim(usageLine(chat.messages))}\n`);
    } catch (error) {
      renderer.stopSpinner();
      process.stdout.write(`${red((error as Error).message)}\n`);
    }
  }
  renderer.stopSpinner();
  rl.close();
  preview.setAgentStatus({ connected: false });
  await preview.close();
  process.stdout.write("\n");
  return 0;
}
