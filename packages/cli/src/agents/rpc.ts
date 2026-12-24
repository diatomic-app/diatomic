import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { lastLine, parseLine, start } from "./process.js";

type Json = Record<string, unknown>;

/** JSON-RPC over an agent's stdin and stdout, one message per line. */
export class Connection {
  private nextId = 1;
  private waiting = new Map<
    number,
    { done: (value: Json) => void; fail: (error: Error) => void }
  >();
  private closed: Error | undefined;
  readonly child: ChildProcessWithoutNullStreams;
  private markEnded: (reason: Promise<never>) => void = () => {};
  /** Rejects when the process ends, with why. */
  readonly whenEnded = new Promise<never>((done) => {
    this.markEnded = done;
  });

  constructor(
    command: string,
    args: string[],
    cwd: string,
    private label: string,
    env: Record<string, string>,
    private onRequest: (method: string, params: Json) => unknown,
    private onNotification: (method: string, params: Json) => void,
  ) {
    const { child, stderr } = start(command, args, cwd, env);
    this.child = child;
    child.once("error", (error) => this.end(error));
    child.once("close", (code) =>
      this.end(new Error(lastLine(stderr()) || `${label} quit (exit code ${code}).`)),
    );
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = parseLine(line);
      if (message) this.receive(message);
    });
  }

  get ended(): boolean {
    return this.closed !== undefined;
  }

  request(method: string, params: Json, timeout?: number): Promise<Json> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise<Json>((done, fail) => {
      const timer = timeout
        ? setTimeout(() => {
            this.waiting.delete(id);
            fail(new Error(`${this.label} didn't answer.`));
          }, timeout)
        : undefined;
      this.waiting.set(id, {
        done: (value) => {
          clearTimeout(timer);
          done(value);
        },
        fail: (error) => {
          clearTimeout(timer);
          fail(error);
        },
      });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params: Json): void {
    this.send({ method, params });
  }

  private send(message: Json): void {
    if (!this.closed) this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  private receive(message: Json): void {
    const params = (message.params ?? {}) as Json;
    if (typeof message.method === "string") {
      if (message.id === undefined) {
        this.onNotification(message.method, params);
        return;
      }
      const { id, method } = message;
      // An answer can wait for the person, and other messages arrive meanwhile.
      void (async () => {
        const result = await this.onRequest(method, params);
        this.send(
          result === undefined
            ? { id, error: { code: -32601, message: "Method not found" } }
            : { id, result },
        );
      })().catch((error: Error) =>
        this.send({ id, error: { code: -32603, message: error.message } }),
      );
      return;
    }
    const pending = this.waiting.get(message.id as number);
    if (!pending) return;
    this.waiting.delete(message.id as number);
    const error = message.error as { message?: string; data?: unknown } | undefined;
    if (error) pending.fail(new Error(error.message || `${this.label} reported an error.`));
    else pending.done((message.result ?? {}) as Json);
  }

  private end(error: Error): void {
    if (this.closed) return;
    this.closed = error;
    const reason = Promise.reject(error);
    reason.catch(() => {});
    this.whenEnded.catch(() => {});
    this.markEnded(reason);
    for (const { fail } of this.waiting.values()) fail(error);
    this.waiting.clear();
  }
}
