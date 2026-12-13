/**
 * End to end: run the built CLI against a local fake of the Messages API, so the whole path
 * (CLI → agent loop → Anthropic SDK → tools) is tested without a real key or network.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../dist/main.js", import.meta.url));

type Block =
  { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: object };

function sse(blocks: Block[], stopReason: string): string {
  const events: [string, object][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
    ],
  ];
  blocks.forEach((block, index) => {
    if (block.type === "text") {
      events.push([
        "content_block_start",
        { type: "content_block_start", index, content_block: { type: "text", text: "" } },
      ]);
      events.push([
        "content_block_delta",
        { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
      ]);
    } else {
      events.push([
        "content_block_start",
        {
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id: block.id, name: block.name, input: {} },
        },
      ]);
      events.push([
        "content_block_delta",
        {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
        },
      ]);
    }
    events.push(["content_block_stop", { type: "content_block_stop", index }]);
  });
  events.push([
    "message_delta",
    {
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 5 },
    },
  ]);
  events.push(["message_stop", { type: "message_stop" }]);
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw);
}

let server: Server;
let baseURL: string;
const requests: Record<string, unknown>[] = [];
const headers: IncomingMessage["headers"][] = [];

beforeAll(async () => {
  // Turn 1: write a file. Turn 2: run a command. Turn 3: answer.
  const script = [
    sse(
      [
        { type: "text", text: "Writing it." },
        {
          type: "tool_use",
          id: "t1",
          name: "write",
          input: { path: "hello.txt", content: "hi there" },
        },
      ],
      "tool_use",
    ),
    sse(
      [{ type: "tool_use", id: "t2", name: "bash", input: { command: "cat hello.txt" } }],
      "tool_use",
    ),
    sse([{ type: "text", text: "All done." }], "end_turn"),
  ];
  server = createServer(async (req, res) => {
    requests.push(await body(req));
    headers.push(req.headers);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(script.shift() ?? sse([{ type: "text", text: "extra" }], "end_turn"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

function run(
  args: string[],
  cwd: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: "sk-test",
        ANTHROPIC_BASE_URL: baseURL,
        NO_COLOR: "1",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

describe("diatomic -p", () => {
  it("runs a prompt through tools to an answer", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "diatomic-e2e-"));
    const result = await run(["--yolo", "-p", "say hi in a file"], cwd);

    expect(result.code).toBe(0);
    expect(await readFile(join(cwd, "hello.txt"), "utf8")).toBe("hi there");
    expect(result.stdout).toContain("Writing it.");
    expect(result.stdout).toContain("bash cat hello.txt");
    expect(result.stdout).toContain("All done.");
    expect(result.stderr).toContain("tokens:");

    expect(requests).toHaveLength(3);
    const first = requests[0] as Record<string, unknown>;
    expect(first).toMatchObject({
      model: "claude-opus-5-5",
      stream: true,
      thinking: { type: "adaptive", display: "summarized" },
      fallbacks: "default",
    });
    expect(headers[0]?.["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    // The third request carries the bash result back to the model.
    const last = (requests[2]?.messages as { content: unknown }[] | undefined)?.at(-1);
    expect(JSON.stringify(last)).toContain("hi there");
  }, 20_000);
});
