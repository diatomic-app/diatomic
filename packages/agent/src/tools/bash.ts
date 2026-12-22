import { spawn } from "node:child_process";
import type { AgentTool } from "../types.js";
import { type ToolOptions, text } from "./paths.js";

/** About 3,000 tokens. The start says what ran, and the end how it went. */
const MAX_OUTPUT = 12_000;
const HEAD = 3_000;

export function createBashTool(options: ToolOptions = {}): AgentTool<{
  command: string;
  timeout?: number;
}> {
  return {
    name: "bash",
    label: "Run command",
    description: `Run a shell command with bash in the working folder and return its combined stdout and stderr and exit code. Output over ${MAX_OUTPUT} characters loses its middle, so filter long output. Each call starts a new shell.`,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
      idempotentHint: false,
    },
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command to run" },
        timeout: {
          type: "integer",
          description: "Seconds before the command is killed. Default 120",
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
    executionMode: "sequential",
    execute(_id, { command, timeout }, signal, onUpdate) {
      const cwd = options.cwd ?? process.cwd();
      return new Promise((resolve, reject) => {
        const child = spawn("bash", ["-c", command], {
          cwd,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        let head = "";
        let dropped = 0;
        let timedOut = false;
        const kill = () => {
          try {
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        };
        const timer = setTimeout(
          () => {
            timedOut = true;
            kill();
          },
          (timeout ?? 120) * 1000,
        );
        const onAbort = () => kill();
        signal?.addEventListener("abort", onAbort, { once: true });
        const collect = (chunk: Buffer) => {
          output += chunk.toString("utf8");
          if (output.length > MAX_OUTPUT * 2) {
            const from = head ? 0 : HEAD;
            head ||= output.slice(0, HEAD);
            const tail = output.slice(-MAX_OUTPUT);
            dropped += output.length - from - tail.length;
            output = tail;
          }
          onUpdate?.(text(clip(head, output, dropped)));
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        child.on("error", (error) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          const body = clip(head, output, dropped).trimEnd() || "(no output)";
          if (signal?.aborted)
            return resolve({ ...text(`${body}\n\nCommand aborted`), isError: true });
          if (timedOut) {
            return resolve({
              ...text(`${body}\n\nCommand timed out after ${timeout ?? 120}s`),
              isError: true,
            });
          }
          resolve({
            ...text(`${body}\n\nExit code: ${code}`),
            isError: code !== 0,
            details: { exitCode: code },
          });
        });
      });
    },
  };
}

/** The start and end of the output. `head` and `dropped` are what was already cut from it. */
function clip(head: string, output: string, dropped: number): string {
  if (!head && output.length <= MAX_OUTPUT) return output;
  const start = head || output.slice(0, HEAD);
  const rest = head ? output : output.slice(HEAD);
  const end = rest.slice(-(MAX_OUTPUT - HEAD));
  const left = dropped + rest.length - end.length;
  return left ? `${start}\n… ${left} characters left out …\n${end}` : start + end;
}
