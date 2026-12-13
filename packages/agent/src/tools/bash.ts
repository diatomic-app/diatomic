import { spawn } from "node:child_process";
import type { AgentTool } from "../types.js";
import { type ToolOptions, text } from "./paths.js";

const MAX_OUTPUT = 30_000;

export function createBashTool(options: ToolOptions = {}): AgentTool<{
  command: string;
  timeout?: number;
}> {
  return {
    name: "bash",
    label: "Run command",
    description: `Run a shell command with bash in the working folder and return its combined stdout and stderr (the last ${MAX_OUTPUT} characters if longer) and exit code. Each call starts a new shell.`,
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
          if (output.length > MAX_OUTPUT * 2) output = output.slice(-MAX_OUTPUT);
          onUpdate?.(text(tail(output)));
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
          const body = tail(output).trimEnd() || "(no output)";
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

function tail(output: string): string {
  return output.length > MAX_OUTPUT ? `…${output.slice(-MAX_OUTPUT)}` : output;
}
