import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  Agent,
  type AgentTool,
  AnthropicProvider,
  createDefaultTools,
  defaultSystemPrompt,
  type Effort,
  type ModelProvider,
  OpenAICompatibleProvider,
  withToolSearch,
} from "@diatomic-app/agent";
import type { ResolvedAuth } from "../config.js";
import { summarizeArgs } from "../render.js";
import { DECLINED, designQuestion, inProject, lineDiff, type Question } from "./ask.js";
import { type AgentSession, efforts, type SessionContext } from "./types.js";

/** The model provider for the person's API key, with the model and effort to use. */
export function createProvider(
  auth: ResolvedAuth,
  model: string = auth.model,
  effort?: Effort,
): ModelProvider {
  return auth.provider === "anthropic"
    ? new AnthropicProvider({
        model,
        ...(effort ? { effort } : {}),
        ...(auth.source === "saved" && auth.apiKey ? { apiKey: auth.apiKey } : {}),
      })
    : new OpenAICompatibleProvider({
        name: auth.provider,
        baseUrl: auth.baseUrl,
        model,
        ...(auth.apiKey ? { apiKey: auth.apiKey } : {}),
      });
}

/** What to ask the person about a call to one of Diatomic's tools; nothing for one that looks. */
async function builtinQuestion(
  tool: AgentTool,
  args: Record<string, unknown>,
  ctx: SessionContext,
): Promise<Question | undefined> {
  if (tool.name === "bash") return { kind: "command", detail: String(args.command ?? "") };
  if (tool.name === "edit" || tool.name === "write") {
    const path = String(args.path ?? "");
    const before =
      tool.name === "edit"
        ? String(args.oldText ?? "")
        : inProject(ctx.cwd, path)
          ? await readFile(resolve(ctx.cwd, path), "utf8").catch(() => "")
          : "";
    return {
      kind: "edit",
      detail: path,
      diff: lineDiff(before, String(args.newText ?? args.content ?? "")),
    };
  }
  const question = designQuestion(tool.name, args, ctx.writeTools);
  return question === true ? undefined : question;
}

/** Diatomic's own agent on an API key, for when no other agent is installed or wanted. */
export function builtinSession(
  auth: ResolvedAuth,
  ctx: SessionContext & {
    root: string;
    previewUrl: () => string | undefined;
    onFocus?: (target: {
      slug?: string;
      file?: string;
      component?: string;
    }) => Promise<string[] | undefined> | string[] | undefined;
  },
): AgentSession {
  const tools = withToolSearch(
    createDefaultTools({
      cwd: ctx.cwd,
      allowOutsideCwd: false,
      workspace: ctx.root,
      projectRoot: ctx.cwd,
      previewUrl: ctx.previewUrl,
      ...(ctx.onFocus ? { onFocus: ctx.onFocus } : {}),
    }),
  );
  let agent: Agent | undefined;
  return {
    async options() {
      return {
        models: [{ id: auth.model, name: auth.model }],
        // Only the Anthropic API takes an effort level here.
        efforts:
          auth.provider === "anthropic" ? efforts(["low", "medium", "high", "xhigh", "max"]) : [],
        customModel: true,
      };
    },
    async run(prompt, choice, events, signal) {
      // A new model or effort carries the conversation over.
      const turn = new Agent({
        provider: createProvider(auth, choice.model, choice.effort as Effort | undefined),
        tools,
        systemPrompt: defaultSystemPrompt({ cwd: ctx.cwd, tools }),
        messages: [...(agent?.messages ?? [])],
        beforeToolCall: async ({ tool, args }) => {
          if (choice.mode === "ask") {
            const question = await builtinQuestion(
              tool,
              (args ?? {}) as Record<string, unknown>,
              ctx,
            );
            return !question || (await events.ask(question))
              ? undefined
              : { block: true, reason: DECLINED };
          }
          return tool.name === "bash" && !ctx.yolo
            ? {
                block: true,
                reason:
                  "Commands aren't allowed from the preview's chat (the user can start it with --yolo).",
              }
            : undefined;
        },
      });
      agent = turn;
      const calls = new Map<string, { name: string; detail: string; path?: string }>();
      turn.subscribe((event) => {
        if (event.type === "message_update" && event.event.type === "text_delta")
          events.text(event.event.delta);
        else if (event.type === "message_end") events.endText();
        else if (event.type === "tool_execution_start") {
          const path = (event.args as { path?: unknown } | undefined)?.path;
          const call = {
            name: event.toolName,
            detail: summarizeArgs(event.args),
            ...(typeof path === "string" && /^(?:write|edit)$/.test(event.toolName)
              ? { path }
              : {}),
          };
          calls.set(event.toolCallId, call);
          events.tool({ id: event.toolCallId, ...call, status: "running" });
        } else if (event.type === "tool_execution_end") {
          const call = calls.get(event.toolCallId);
          if (call)
            events.tool({
              id: event.toolCallId,
              ...call,
              status: event.isError ? "error" : "done",
            });
        }
      });
      const abort = () => turn.abort();
      signal.addEventListener("abort", abort, { once: true });
      try {
        const final = await turn.prompt(prompt);
        if (final?.stopReason === "error" && !signal.aborted)
          throw new Error(final.errorMessage ?? "The request failed.");
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
    close() {
      agent?.abort();
    },
  };
}
