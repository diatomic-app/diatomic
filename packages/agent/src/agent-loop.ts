/**
 * The agent loop: call the model, run the tools it asks for, feed the results back, repeat
 * until it stops.
 *
 * Adapted from pi's agent loop (packages/agent/src/agent-loop.ts in badlogic/pi-mono, MIT,
 * Copyright (c) 2026 Earendil Inc.; see NOTICE). Kept from pi: the outer and inner loops with
 * steering and follow-up messages, the event sequence, before/after tool hooks, parallel and
 * sequential tool execution with results in call order, and failing every tool call from a
 * message cut off by the output token limit. Left out for now: context transforms, per-turn
 * model changes and proxies.
 *
 * Added to pi's: tools loaded on demand (tool-search.ts) and limits on going in circles
 * (loop-guard.ts).
 */

import { LoopGuard, MAX_FAILED_TURNS, withoutRepeat } from "./loop-guard.js";
import { unwrapToolRun } from "./tool-search.js";
import type {
  AgentEventSink,
  AgentLoopConfig,
  AgentTool,
  AssistantMessage,
  Message,
  ToolCall,
  ToolResult,
  ToolResultMessage,
} from "./types.js";
import { validateArguments } from "./validate.js";

/**
 * Run the agent on new prompt messages, on top of an existing transcript.
 * Returns every message the run added, prompts included. Never rejects for model or tool
 * failures: those end up in the returned messages.
 */
export async function runAgentLoop(
  prompts: Message[],
  history: readonly Message[],
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal?: AbortSignal,
): Promise<Message[]> {
  const transcript: Message[] = [...history, ...prompts];
  const newMessages: Message[] = [...prompts];

  await emit({ type: "agent_start" });
  await emit({ type: "turn_start" });
  for (const message of prompts) {
    await emit({ type: "message_start", message });
    await emit({ type: "message_end", message });
  }

  await runLoop(transcript, newMessages, config, emit, signal);
  return newMessages;
}

async function runLoop(
  transcript: Message[],
  newMessages: Message[],
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
): Promise<void> {
  const maxTurns = config.maxTurns ?? 100;
  const guard = new LoopGuard();
  let turns = 0;
  let firstTurn = true;
  // The user may have typed while we were starting up.
  let pending: Message[] = (await config.getSteeringMessages?.()) ?? [];

  // Outer loop: keeps going while follow-up messages arrive after the agent would stop.
  while (true) {
    let hasMoreToolCalls = true;

    // Inner loop: one model call per pass, plus the tool calls it asks for.
    while (hasMoreToolCalls || pending.length > 0) {
      if (!firstTurn) await emit({ type: "turn_start" });
      firstTurn = false;

      if (pending.length > 0) guard.reset();
      for (const message of pending) {
        await emit({ type: "message_start", message });
        await emit({ type: "message_end", message });
        transcript.push(message);
        newMessages.push(message);
      }
      pending = [];

      const stop = async (reason: string) => {
        const message = stoppedMessage(config, reason);
        await emit({ type: "message_start", message });
        await emit({ type: "message_end", message });
        newMessages.push(message);
        await emit({ type: "turn_end", message, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
      };
      if (turns >= maxTurns) return stop(`Stopped after ${maxTurns} model calls (maxTurns).`);
      turns++;

      const message = await streamAssistantResponse(transcript, config, emit, signal);
      transcript.push(message);
      newMessages.push(message);

      if (message.stopReason === "error" || message.stopReason === "aborted") {
        await emit({ type: "turn_end", message, toolResults: [] });
        await emit({ type: "agent_end", messages: newMessages });
        return;
      }

      const toolCalls = message.content.filter((c): c is ToolCall => c.type === "toolCall");
      const toolResults: ToolResultMessage[] = [];
      hasMoreToolCalls = false;
      // A refusal can cut a tool call off mid-input, so never run that turn's tools.
      if (toolCalls.length > 0 && message.stopReason !== "refusal") {
        // A "length" stop means the output was cut off by the token limit, so every tool call
        // in the message may carry truncated arguments. Fail them all instead.
        const results =
          message.stopReason === "length"
            ? await failTruncatedToolCalls(toolCalls, emit)
            : await executeToolCalls(toolCalls, config, emit, signal, guard, transcript);
        toolResults.push(...results);
        hasMoreToolCalls = true;
        for (const result of results) {
          transcript.push(result);
          newMessages.push(result);
        }
      }

      await emit({ type: "turn_end", message, toolResults });
      pending = (await config.getSteeringMessages?.()) ?? [];
      if (guard.turnFailed(toolResults) && pending.length === 0) {
        await emit({ type: "turn_start" });
        return stop(
          `Stopped: every tool call failed ${MAX_FAILED_TURNS} times in a row. Say how to go on, or what to try instead.`,
        );
      }
    }

    // The agent would stop here. Pick up follow-up messages, if any.
    const followUps = (await config.getFollowUpMessages?.()) ?? [];
    if (followUps.length > 0) {
      pending = followUps;
      continue;
    }
    break;
  }

  await emit({ type: "agent_end", messages: newMessages });
}

async function streamAssistantResponse(
  transcript: readonly Message[],
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
): Promise<AssistantMessage> {
  const partial: AssistantMessage = {
    role: "assistant",
    content: [],
    provider: config.provider.name,
    model: config.provider.model,
    stopReason: "stop",
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    timestamp: Date.now(),
  };
  await emit({ type: "message_start", message: { ...partial, content: [] } });

  const updates: Promise<void>[] = [];
  const message = await config.provider.stream(
    {
      systemPrompt: config.systemPrompt,
      messages: [...transcript],
      tools: config.tools,
      ...(signal ? { signal } : {}),
    },
    (event) => {
      applyStreamEvent(partial, event);
      updates.push(
        Promise.resolve(
          emit({
            type: "message_update",
            event,
            message: { ...partial, content: [...partial.content] },
          }),
        ),
      );
    },
  );
  await Promise.all(updates);
  await emit({ type: "message_end", message });
  return message;
}

function applyStreamEvent(
  partial: AssistantMessage,
  event: Parameters<Parameters<AgentLoopConfig["provider"]["stream"]>[1]>[0],
): void {
  const last = partial.content.at(-1);
  switch (event.type) {
    case "text_delta":
      if (last?.type === "text") last.text += event.delta;
      else partial.content.push({ type: "text", text: event.delta });
      return;
    case "thinking_delta":
      if (last?.type === "thinking") last.thinking += event.delta;
      else partial.content.push({ type: "thinking", thinking: event.delta });
      return;
    case "toolcall_start":
      partial.content.push({ type: "toolCall", id: event.id, name: event.name, arguments: {} });
      return;
  }
}

async function failTruncatedToolCalls(
  toolCalls: ToolCall[],
  emit: AgentEventSink,
): Promise<ToolResultMessage[]> {
  const messages: ToolResultMessage[] = [];
  for (const toolCall of toolCalls) {
    await emit({
      type: "tool_execution_start",
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      args: toolCall.arguments,
    });
    const outcome: Outcome = {
      toolCall,
      result: errorResult(
        `Tool call "${toolCall.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`,
      ),
      isError: true,
    };
    messages.push(await finishCall(outcome, emit));
  }
  return messages;
}

interface Outcome {
  toolCall: ToolCall;
  result: ToolResult;
  isError: boolean;
  durationMs?: number;
}

type Prepared =
  | { kind: "ready"; toolCall: ToolCall; tool: AgentTool; args: Record<string, unknown> }
  | { kind: "done"; outcome: Outcome };

async function executeToolCalls(
  requested: ToolCall[],
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
  guard: LoopGuard,
  transcript: readonly Message[],
): Promise<ToolResultMessage[]> {
  const toolCalls = requested.map(unwrapToolRun);
  const finish = (outcome: Outcome) => {
    const { toolCall, result, isError } = outcome;
    guard.record(
      toolCall,
      config.tools.find((t) => t.name === toolCall.name),
      isError,
    );
    return finishCall({ ...outcome, result: withoutRepeat(toolCall, result, transcript) }, emit);
  };
  const sequential =
    config.toolExecution === "sequential" ||
    toolCalls.some(
      (tc) => config.tools.find((t) => t.name === tc.name)?.executionMode === "sequential",
    );

  if (sequential) {
    const messages: ToolResultMessage[] = [];
    for (const toolCall of toolCalls) {
      await emitStart(toolCall, emit);
      const prepared = await prepareToolCall(toolCall, config, signal, guard);
      const outcome =
        prepared.kind === "done"
          ? prepared.outcome
          : await runPrepared(prepared, config, emit, signal);
      messages.push(await finish(outcome));
    }
    return messages;
  }

  // Parallel: prepare (validate, ask hooks) in order, then run the approved calls together.
  // Results go back in call order whatever order the tools finish in.
  const running: Promise<Outcome>[] = [];
  for (const toolCall of toolCalls) {
    await emitStart(toolCall, emit);
    const prepared = await prepareToolCall(toolCall, config, signal, guard);
    running.push(
      prepared.kind === "done"
        ? Promise.resolve(prepared.outcome)
        : runPrepared(prepared, config, emit, signal),
    );
  }
  const outcomes = await Promise.all(running);
  const messages: ToolResultMessage[] = [];
  for (const outcome of outcomes) messages.push(await finish(outcome));
  return messages;
}

async function prepareToolCall(
  toolCall: ToolCall,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  guard: LoopGuard,
): Promise<Prepared> {
  const fail = (text: string): Prepared => ({
    kind: "done",
    outcome: { toolCall, result: errorResult(text), isError: true },
  });
  if (signal?.aborted) return fail("Operation aborted");
  const tool = config.tools.find((t) => t.name === toolCall.name);
  if (!tool) return fail(`Tool ${toolCall.name} not found`);
  const refusal = guard.refuse(toolCall);
  if (refusal) return fail(refusal);

  try {
    const args = validateArguments(tool.parameters, toolCall.arguments, tool.name);
    if (config.beforeToolCall) {
      const decision = await config.beforeToolCall({ toolCall, args, tool }, signal);
      if (signal?.aborted) return fail("Operation aborted");
      if (decision?.block) return fail(decision.reason ?? "Tool execution was blocked");
    }
    return { kind: "ready", toolCall, tool, args };
  } catch (error) {
    return fail(messageOf(error));
  }
}

async function runPrepared(
  prepared: Extract<Prepared, { kind: "ready" }>,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
): Promise<Outcome> {
  const { toolCall, tool, args } = prepared;
  if (signal?.aborted) return { toolCall, result: errorResult("Operation aborted"), isError: true };

  const startedAt = performance.now();
  const updates: Promise<void>[] = [];
  let acceptingUpdates = true;
  let result: ToolResult;
  let isError: boolean;
  try {
    result = await tool.execute(toolCall.id, args, signal, (partialResult) => {
      if (!acceptingUpdates) return;
      updates.push(
        Promise.resolve(
          emit({
            type: "tool_execution_update",
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            partialResult,
          }),
        ),
      );
    });
    isError = result.isError === true;
  } catch (error) {
    result = errorResult(messageOf(error));
    isError = true;
  }
  acceptingUpdates = false;
  await Promise.all(updates);
  const durationMs = Math.round(performance.now() - startedAt);

  if (config.afterToolCall) {
    try {
      const change = await config.afterToolCall({ toolCall, result, isError }, signal);
      if (change) {
        result = { ...result, ...change };
        isError = change.isError ?? isError;
      }
    } catch (error) {
      result = errorResult(messageOf(error));
      isError = true;
    }
  }
  return { toolCall, result, isError, durationMs };
}

async function emitStart(toolCall: ToolCall, emit: AgentEventSink): Promise<void> {
  await emit({
    type: "tool_execution_start",
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    args: toolCall.arguments,
  });
}

async function finishCall(outcome: Outcome, emit: AgentEventSink): Promise<ToolResultMessage> {
  await emit({
    type: "tool_execution_end",
    toolCallId: outcome.toolCall.id,
    toolName: outcome.toolCall.name,
    result: outcome.result,
    isError: outcome.isError,
    ...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
  });
  const message: ToolResultMessage = {
    role: "toolResult",
    toolCallId: outcome.toolCall.id,
    toolName: outcome.toolCall.name,
    content: outcome.result.content ?? [],
    isError: outcome.isError,
    ...(outcome.result.details === undefined ? {} : { details: outcome.result.details }),
    ...(outcome.durationMs === undefined ? {} : { durationMs: outcome.durationMs }),
    timestamp: Date.now(),
  };
  await emit({ type: "message_start", message });
  await emit({ type: "message_end", message });
  return message;
}

function stoppedMessage(config: AgentLoopConfig, text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    provider: config.provider.name,
    model: config.provider.model,
    stopReason: "error",
    errorMessage: text,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    timestamp: Date.now(),
  };
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
