/** End to end: start `diatomic mcp` and talk to it with the official MCP client. */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../dist/main.js", import.meta.url));

async function connect(args: string[]): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", ...args] }),
  );
  return client;
}

describe("diatomic mcp", () => {
  it("serves design_scale only by default", async () => {
    const client = await connect([]);
    try {
      expect(client.getServerVersion()?.name).toBe("diatomic");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["design_scale"]);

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
    } finally {
      await client.close();
    }
  }, 20_000);

  it("adds file and shell tools with --with-file-tools", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "diatomic-mcp-"));
    const client = await connect(["--with-file-tools", "-C", cwd]);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["read", "write", "edit", "bash", "design_scale"]);
      await client.callTool({ name: "write", arguments: { path: "x.txt", content: "hello" } });
      expect(await readFile(join(cwd, "x.txt"), "utf8")).toBe("hello");
    } finally {
      await client.close();
    }
  }, 20_000);
});
