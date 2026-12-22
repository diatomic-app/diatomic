import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Start an agent's command in the project. No shell, so nothing in the arguments is expanded. */
export function start(
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): { child: ChildProcessWithoutNullStreams; stderr: () => string } {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let errors = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    errors = (errors + chunk).slice(-4000);
  });
  // Writing to an agent that already quit fails here; its exit is what gets reported.
  child.stdin.on("error", () => {});
  return { child, stderr: () => errors.trim() };
}

/** Ask a process to stop, and make it when it doesn't. */
export function stop(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  timer.unref();
  child.once("exit", () => clearTimeout(timer));
}

export function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Writes to a running command's stdin, one JSON message per line. */
export interface JsonLinesInput {
  send(message: Record<string, unknown>): void;
  end(): void;
}

/**
 * Run a command that prints one JSON event per line, with the prompt on its stdin. Resolves with
 * the exit code once it has exited and every line has been handled. An interactive command's
 * stdin stays open for answers, until `io.end`.
 */
export async function runJsonLines(options: {
  command: string;
  args: string[];
  cwd: string;
  input: string;
  signal: AbortSignal;
  onEvent: (event: Record<string, unknown>, io: JsonLinesInput) => void;
  interactive?: boolean;
}): Promise<{ code: number | null; stderr: string }> {
  if (options.signal.aborted) return { code: null, stderr: "" };
  const { child, stderr } = start(options.command, options.args, options.cwd);
  const abort = () => stop(child);
  options.signal.addEventListener("abort", abort, { once: true });
  try {
    const exited = new Promise<number | null>((done, fail) => {
      child.once("error", fail);
      child.once("close", done);
    });
    // Without this, a command that can't start would reject before anything awaits it.
    exited.catch(() => {});
    if (options.interactive) child.stdin.write(`${options.input}\n`);
    else child.stdin.end(options.input);
    const io: JsonLinesInput = {
      send: (message) => {
        if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
      },
      end: () => child.stdin.end(),
    };
    for await (const line of createInterface({ input: child.stdout })) {
      const event = parseLine(line);
      if (event && !options.signal.aborted) options.onEvent(event, io);
    }
    return { code: await exited, stderr: stderr() };
  } finally {
    options.signal.removeEventListener("abort", abort);
  }
}

/** The last line of an agent's error output, which is usually the one that says what's wrong. */
export function lastLine(text: string): string {
  return text.split("\n").filter(Boolean).pop()?.trim().slice(0, 400) ?? "";
}
