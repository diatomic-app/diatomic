import type { BeforeToolCallContext, BeforeToolCallResult } from "@diatomic-app/agent";

/** Tools that change source files or run commands, and so need the user's yes unless --yolo. */
export const MUTATING_TOOLS = new Set(["write", "edit", "bash", "source_change"]);

export type Answer = "yes" | "no" | "always";
export type Ask = (question: string) => Promise<string>;

export function parseAnswer(raw: string): Answer {
  const a = raw.trim().toLowerCase();
  if (a === "a" || a === "always") return "always";
  if (a === "y" || a === "yes" || a === "") return "yes";
  return "no";
}

/**
 * A beforeToolCall hook that asks before the tools in MUTATING_TOOLS. "always" approves that tool for
 * the rest of the session. With no way to ask (one-shot mode), mutating calls are refused.
 */
export function createApprover(options: {
  yolo: boolean;
  ask?: Ask;
  describe: (ctx: BeforeToolCallContext) => string;
}) {
  const always = new Set<string>();
  return async (ctx: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
    const name = ctx.tool.name;
    if (name === "source_change" && ctx.args.dryRun === true) return undefined;
    if (options.yolo || !MUTATING_TOOLS.has(name) || always.has(name)) return undefined;
    if (!options.ask) {
      return {
        block: true,
        reason: `The user has not allowed ${name} in this mode (run with --yolo to allow it).`,
      };
    }
    const answer = parseAnswer(
      await options.ask(`Allow ${options.describe(ctx)}? [Y]es / [n]o / [a]lways ${name} `),
    );
    if (answer === "always") always.add(name);
    if (answer === "no") return { block: true, reason: `The user declined this ${name} call.` };
    return undefined;
  };
}
