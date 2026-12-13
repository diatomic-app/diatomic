/**
 * A stateful agent: holds the transcript, runs the loop, and lets a UI subscribe to events,
 * steer a run in progress, queue follow-ups, and abort.
 *
 * Shaped after pi's Agent class (badlogic/pi-mono, MIT; see NOTICE), without its proxy and
 * session plumbing.
 */

import { runAgentLoop } from "./agent-loop.js";
import type {
  AgentEvent,
  AgentLoopConfig,
  AgentTool,
  AssistantMessage,
  Message,
  ModelProvider,
  UserMessage,
} from "./types.js";

export interface AgentOptions
  extends Omit<AgentLoopConfig, "getSteeringMessages" | "getFollowUpMessages"> {
  /** Earlier transcript to resume from. */
  messages?: Message[];
}

export class Agent {
  private config: AgentOptions;
  private transcript: Message[];
  private listeners = new Set<(event: AgentEvent) => void | Promise<void>>();
  private steering: Message[] = [];
  private followUps: Message[] = [];
  private controller: AbortController | undefined;

  constructor(options: AgentOptions) {
    const { messages, ...config } = options;
    this.config = config;
    this.transcript = [...(messages ?? [])];
  }

  get messages(): readonly Message[] {
    return this.transcript;
  }

  get provider(): ModelProvider {
    return this.config.provider;
  }

  get tools(): readonly AgentTool[] {
    return this.config.tools;
  }

  get isRunning(): boolean {
    return this.controller !== undefined;
  }

  /** Listen to every event of every run. Returns a function that stops listening. */
  subscribe(listener: (event: AgentEvent) => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Send a prompt and run until the agent stops. Resolves with the final assistant message.
   * Throws if a run is already in progress: use {@link steer} or {@link followUp} then.
   */
  async prompt(input: string | UserMessage): Promise<AssistantMessage | undefined> {
    if (this.controller) throw new Error("Agent is already running; use steer() or followUp()");
    const message = typeof input === "string" ? userMessage(input) : input;
    const controller = new AbortController();
    this.controller = controller;
    try {
      const added = await runAgentLoop(
        [message],
        this.transcript,
        {
          ...this.config,
          getSteeringMessages: () => this.steering.splice(0),
          getFollowUpMessages: () => this.followUps.splice(0),
        },
        async (event) => {
          for (const listener of this.listeners) await listener(event);
        },
        controller.signal,
      );
      this.transcript.push(...added);
      return [...added].reverse().find((m): m is AssistantMessage => m.role === "assistant");
    } finally {
      this.controller = undefined;
    }
  }

  /** Add a message to a run in progress; the model sees it before its next call. */
  steer(text: string): void {
    this.steering.push(userMessage(text));
  }

  /** Queue a message for when the agent would otherwise stop. */
  followUp(text: string): void {
    this.followUps.push(userMessage(text));
  }

  /** Cancel the run in progress, if any. */
  abort(): void {
    this.controller?.abort();
  }

  /** Forget the transcript. */
  reset(): void {
    if (this.controller) throw new Error("Cannot reset while running");
    this.transcript = [];
    this.steering = [];
    this.followUps = [];
  }
}

export function userMessage(text: string): UserMessage {
  return { role: "user", content: text, timestamp: Date.now() };
}
