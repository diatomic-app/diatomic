/** End to end: start `diatomic mcp` and talk to it with the official MCP client. */

import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";

const DESIGN_TOOLS = [
  "design_scale",
  "component_render",
  "component_check",
  "design_export",
  "project_scan",
  "project_context",
  "project_import",
  "component_list",
  "component_save",
  "component_data",
  "component_examples_save",
  "comments_list",
  "selection_get",
  "component_show",
  "comment_reply",
  "theme_set",
  "brand_get",
  "brand_study",
  "brand_infer",
  "brand_write",
];

const cli = fileURLToPath(new URL("../dist/main.js", import.meta.url));

async function connect(args: string[]): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", ...args] }),
  );
  return client;
}

describe("diatomic mcp", () => {
  it("serves the design tools only by default", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "diatomic-mcp-"));
    const client = await connect(["-C", cwd, "--no-open"]);
    try {
      expect(client.getServerVersion()?.name).toBe("diatomic");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(DESIGN_TOOLS);
      // Both Claude's and OpenAI's directories require a title and these hints on every tool.
      expect(tools[0]?.annotations).toMatchObject({
        title: "Design scale",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });

      const result = await client.callTool({
        name: "design_scale",
        arguments: { spacingBase: 4, typeBase: 16, typeRatio: 1.25 },
      });
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toMatchObject({
        spacing: [0, 4, 8, 12, 16, 24, 32, 48, 64],
      });

      const bad = await client.callTool({ name: "design_scale", arguments: { spacingBase: "4" } });
      expect(bad.isError).toBe(true);
      expect(JSON.stringify(bad.content)).toContain("spacingBase must be a number");

      // Saving a component writes it to the workspace and starts the browser preview.
      const saved = await client.callTool({
        name: "component_save",
        arguments: { spec: { name: "Primary button", kind: "button", label: "Save" } },
      });
      expect(saved.isError).toBe(false);
      const file = await readFile(join(cwd, "diatomic/components/primary-button.json"), "utf8");
      expect(JSON.parse(file)).toMatchObject({ name: "Primary button", kind: "button" });
      const preview = /(http:\/\/[^\s"#/]+)/.exec(JSON.stringify(saved.content))?.[1];
      expect(preview).toBeDefined();
      const page = await fetch(`${preview}/`);
      expect(await page.text()).toContain("Primary button");
    } finally {
      await client.close();
    }
  }, 20_000);

  it("adds file and shell tools with --with-file-tools", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "diatomic-mcp-"));
    const client = await connect(["--with-file-tools", "-C", cwd, "--no-preview"]);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["read", "write", "edit", "bash", ...DESIGN_TOOLS]);
      await client.callTool({ name: "write", arguments: { path: "x.txt", content: "hello" } });
      expect(await readFile(join(cwd, "x.txt"), "utf8")).toBe("hello");
    } finally {
      await client.close();
    }
  }, 20_000);
});

describe("diatomic mcp --http", () => {
  it("serves the design tools over Streamable HTTP", async () => {
    const child = spawn(process.execPath, [cli, "mcp", "--http", "--port", "0"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    try {
      const url = await new Promise<string>((done, fail) => {
        let err = "";
        child.stderr.on("data", (d) => {
          err += d;
          const match = /(http:\/\/\S+\/mcp)/.exec(err);
          if (match?.[1]) done(match[1]);
        });
        child.on("exit", () => fail(new Error(`server exited: ${err}`)));
      });
      const health = await fetch(url.replace(/\/mcp$/, "/healthz"));
      expect(await health.text()).toBe("ok");

      const client = new Client({ name: "test", version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
      const { tools } = await client.listTools();
      // No workspace over HTTP: only the stateless design tools.
      expect(tools.map((t) => t.name)).toEqual(DESIGN_TOOLS.slice(0, 4));
      const result = await client.callTool({
        name: "design_scale",
        arguments: { spacingBase: 8, typeBase: 16, typeRatio: 1.5 },
      });
      expect(result.structuredContent).toMatchObject({
        spacing: [0, 8, 16, 24, 32, 48, 64, 96, 128],
      });
      await client.close();
    } finally {
      child.kill("SIGTERM");
    }
  }, 20_000);
});
