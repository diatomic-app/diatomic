/** End to end: start `diatomic mcp` and talk to it with the official MCP client. */

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { findChrome } from "./screenshot.js";

const DESIGN_TOOLS = [
  "design_scale",
  "component_render",
  "component_check",
  "design_export",
  "project_scan",
  "project_context",
  "project_import",
  "source_change",
  "component_list",
  "prototype_flag",
  "component_save",
  "component_data",
  "component_examples_save",
  "component_examples_generate",
  "component_focus",
  "comments_list",
  "selection_get",
  "comment_reply",
  "theme_set",
  "brand_get",
  "brand_study",
  "brand_infer",
  "brand_write",
  "project_build",
  "component_show",
  "drawings_get",
];

const cli = fileURLToPath(new URL("../dist/main.js", import.meta.url));

async function connect(
  args: string[],
  { views = false, env = {} as Record<string, string> } = {},
): Promise<Client> {
  const extensions = {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  };
  const client = new Client(
    { name: "test", version: "0" },
    { capabilities: views ? { extensions } : {} },
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cli, "mcp", ...args],
      env: { ...getDefaultEnvironment(), ...env },
    }),
  );
  return client;
}

const parsed = (result: unknown) =>
  JSON.parse((result as { content: { text: string }[] }).content[0]?.text ?? "");

/** A project with one real component, in Preact: small, and a dev dependency already. */
async function preactProject(): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "diatomic-mcp-"));
  const design = createRequire(new URL("../../design/package.json", import.meta.url));
  await mkdir(join(cwd, "node_modules"));
  await symlink(dirname(design.resolve("preact/package.json")), join(cwd, "node_modules/preact"));
  await writeFile(join(cwd, "package.json"), '{"dependencies":{"preact":"*"}}');
  await writeFile(
    join(cwd, "Badge.tsx"),
    "export function Badge() { return <span>from-my-project</span> }",
  );
  return cwd;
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
      // Claude Code would give its model structured data instead of the text, so there is none.
      expect(result.structuredContent).toBeUndefined();
      expect(parsed(result)).toMatchObject({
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

  it("tells an agent that repeats a failing call to stop, and keeps its instructions short", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "diatomic-mcp-"));
    const client = await connect(["-C", cwd, "--no-preview"]);
    try {
      // Claude Code cuts instructions off at 2 kB.
      expect(client.getInstructions()?.length).toBeLessThan(2048);
      const call = () =>
        client.callTool({ name: "source_change", arguments: { changes: [{ find: "a" }] } });
      expect(JSON.stringify(await call())).not.toContain("Don't repeat it");
      expect(JSON.stringify(await call())).toContain("has now failed 2 times. Don't repeat it");
    } finally {
      await client.close();
    }
  });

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

describe("component_show", () => {
  const show = { name: "component_show", arguments: { component: "Badge" } };
  type Content = { type: string; text?: string; data?: string }[];

  it("gives clients with views the live component, and the model only a summary", async () => {
    const client = await connect(["-C", await preactProject(), "--no-preview"], { views: true });
    try {
      const { tools } = await client.listTools();
      const uri = "ui://diatomic/live-component.html";
      expect(tools.find((t) => t.name === "component_show")?._meta).toMatchObject({
        ui: { resourceUri: uri },
      });
      expect(tools.find((t) => t.name === "component_frame")?._meta).toEqual({
        ui: { visibility: ["app"] },
      });
      const page = await client.readResource({ uri });
      expect(page.contents[0]).toMatchObject({ mimeType: "text/html;profile=mcp-app" });

      const result = await client.callTool(show);
      expect(result.isError).toBe(false);
      const meta = result._meta as { "diatomic/frame": { html: string } };
      const { html } = meta["diatomic/frame"];
      expect(html).toContain("from-my-project");
      expect(result.structuredContent).toMatchObject({
        note: expect.stringContaining("shown to the user in the chat"),
      });
      const forModel = JSON.stringify([result.content, result.structuredContent]);
      expect(forModel).not.toContain("from-my-project");
      expect(forModel.length).toBeLessThan(2000);

      // What the view calls when its client drops _meta, or reopens an old chat.
      const { request } = result.structuredContent as { request: Record<string, unknown> };
      for (const args of [request, { ...request, id: "gone" }]) {
        const again = await client.callTool({ name: "component_frame", arguments: args });
        expect((again.structuredContent as { html: string }).html).toBe(html);
      }

      // component_render: every instance for the view, a summary for the model.
      const spec = { name: "Go", kind: "button", label: "Go" };
      const rendered = await client.callTool({ name: "component_render", arguments: { spec } });
      const view = rendered._meta?.["diatomic/view"] as { instances: unknown[]; css: string };
      expect(view.instances).toHaveLength(60);
      expect(view.css).toBeTruthy();
      expect(JSON.stringify([rendered.content, rendered.structuredContent]).length).toBeLessThan(
        8000,
      );
    } finally {
      await client.close();
    }
  }, 20_000);

  it("says what a picture needs when there's no browser for one", async () => {
    const client = await connect(["-C", await preactProject(), "--no-preview"], {
      env: { DIATOMIC_CHROME: "/nowhere" },
    });
    try {
      const result = await client.callTool(show);
      expect(result.isError).toBe(false);
      expect(JSON.stringify(result.content)).toMatch(/needs Chrome/);
      expect(result._meta).toBeUndefined();
      const spec = { name: "Go", kind: "button", label: "Go" };
      const rendered = await client.callTool({ name: "component_render", arguments: { spec } });
      expect(rendered.structuredContent).toBeUndefined();
      expect(rendered._meta).toBeUndefined();
      expect(parsed(rendered)).toMatchObject({ findings: [], rendered: { total: 60 } });
    } finally {
      await client.close();
    }
  }, 20_000);

  it("tells the agent what the user sees where the chat shows no live view", async () => {
    const env = { DIATOMIC_CHROME: "/nowhere" };
    const cwd = await preactProject();
    const terminal = await connect(["-C", cwd, "--no-preview"], { env });
    // As the browser preview's own chat starts it, next to the canvas.
    const canvas = await connect(["-C", cwd, "--in-preview"], { env });
    try {
      expect(JSON.stringify((await terminal.callTool(show)).content)).toContain(
        "the user may not see this picture",
      );
      expect(terminal.getInstructions()).not.toContain("on the canvas");
      expect(JSON.stringify((await canvas.callTool(show)).content)).toContain(
        "The user sees Badge on the canvas next to this chat",
      );
      // Live components belong to the chats of desktop coding agents, so none are offered here.
      const tools = (await canvas.listTools()).tools;
      expect(tools.find((t) => t.name === "component_show")?._meta).toBeUndefined();
      expect(tools.map((t) => t.name)).not.toContain("component_frame");
      expect((await canvas.callTool(show)).structuredContent).toBeUndefined();
      expect(canvas.getInstructions()).not.toContain("render it in the chat");
      // First, since clients can cut long instructions.
      expect(canvas.getInstructions()?.slice(0, 700)).toContain("never say a preview");
    } finally {
      await terminal.close();
      await canvas.close();
    }
  }, 20_000);

  it.skipIf(!findChrome())(
    "says a component renders nothing, except when it's in a portal",
    async () => {
      const cwd = await preactProject();
      await writeFile(
        join(cwd, "Dialog.tsx"),
        `import { createPortal } from "preact/compat";
export function Dialog() {
  return createPortal(<div role="dialog" style="position:fixed;top:20px;left:20px">Hello</div>, document.body);
}`,
      );
      await writeFile(join(cwd, "Empty.tsx"), "export function Empty() { return <></> }");
      const client = await connect(["-C", cwd, "--no-preview"]);
      try {
        const said = async (component: string) =>
          JSON.stringify(
            ((await client.callTool({ ...show, arguments: { component } })).content as Content).map(
              (c) => c.text ?? c.type,
            ),
          );
        const dialog = await said("Dialog");
        expect(dialog).toContain("image");
        expect(dialog).not.toContain("Renders nothing");
        expect(await said("Empty")).toContain("Renders nothing");
      } finally {
        await client.close();
      }
    },
    100_000,
  );

  it.skipIf(!findChrome())(
    "gives clients without views a picture",
    async () => {
      const client = await connect(["-C", await preactProject(), "--no-preview"]);
      try {
        const { content } = (await client.callTool(show)) as { content: Content };
        const image = content.find((c) => c.type === "image");
        expect(image, JSON.stringify(content)).toBeDefined();
        // A PNG's first bytes.
        expect(image?.data?.startsWith("iVBORw0KGgo")).toBe(true);
      } finally {
        await client.close();
      }
    },
    60_000,
  );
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
      expect(parsed(result)).toMatchObject({
        spacing: [0, 8, 16, 24, 32, 48, 64, 96, 128],
      });
      await client.close();
    } finally {
      child.kill("SIGTERM");
    }
  }, 20_000);
});
