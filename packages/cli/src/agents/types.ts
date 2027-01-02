import type { Mode, Question } from "./ask.js";

/** One call the agent made to a tool, as shown in the preview's chat. */
export interface ToolCall {
  id: string;
  name: string;
  /** What it was called on: a file, a command. */
  detail?: string;
  /** A file the call changes, so its frame lights up. */
  path?: string;
  status: "running" | "done" | "error";
}

/** What a turn reports while it runs. */
export interface TurnEvents {
  /** The next piece of the agent's reply. */
  text(delta: string): void;
  /** The current message ended: later text starts a new one. */
  endText(): void;
  tool(call: ToolCall): void;
  /**
   * Ask the person about a change, in ask mode. False when they say no, when the turn is stopped,
   * or when `withdrawn` says the agent no longer needs to know.
   */
  ask(question: Question, withdrawn?: AbortSignal): Promise<boolean>;
}

export interface Option {
  id: string;
  name: string;
}

export interface ModelOption extends Option {
  /** Effort levels this model takes, when they differ from the agent's. */
  efforts?: Option[];
}

/** What an agent lets the person choose. An empty list means it has no such choice. */
export interface AgentOptions {
  models: ModelOption[];
  efforts: Option[];
  /** The agent also takes a model id that isn't in the list. */
  customModel: boolean;
}

/** The model and effort to use; an absent one is left to the agent's own settings. */
export interface Choice {
  model?: string;
  effort?: string;
}

/** What one turn runs with. */
export interface TurnChoice extends Choice {
  /** Absent: auto. */
  mode?: Mode;
}

/** A conversation with one agent. Turns run one at a time and share the conversation. */
export interface AgentSession {
  options(): Promise<AgentOptions>;
  /** Run one turn. Rejects with a message fit to show when it fails; resolves when stopped. */
  run(prompt: string, choice: TurnChoice, events: TurnEvents, signal: AbortSignal): Promise<void>;
  close(): void;
}

export interface SessionContext {
  /** The project folder the agent works in. */
  cwd: string;
  /** The command that starts Diatomic's MCP server for the agent. */
  mcp: string[];
  /** Let the agent do things it would ask about (--yolo). */
  yolo: boolean;
  /** Diatomic's MCP tools that change the design, which ask mode asks about. */
  writeTools: readonly string[];
  /** All of Diatomic's MCP tool names, for agents that omit the server prefix in tool titles. */
  tools?: readonly string[];
}

export const EFFORT_NAMES: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

export const efforts = (ids: readonly string[]): Option[] =>
  ids.map((id) => ({
    id,
    name: EFFORT_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1),
  }));
