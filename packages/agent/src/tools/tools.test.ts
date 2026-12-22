import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createBashTool,
  createComponentTools,
  createDesignScaleTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "./index.js";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "diatomic-tools-"));
});
const out = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("");

describe("file tools", () => {
  it("writes, reads and edits a file", async () => {
    await createWriteTool({ cwd }).execute(
      "1",
      { path: "a/b.txt", content: "one\ntwo\nthree" },
      undefined,
    );
    const read = await createReadTool({ cwd }).execute(
      "2",
      { path: "a/b.txt", offset: 2, limit: 1 },
      undefined,
    );
    expect(out(read)).toContain("     2\ttwo");
    expect(out(read)).toContain("showing lines 2-2 of 3");

    await createEditTool({ cwd }).execute(
      "3",
      { path: "a/b.txt", oldText: "two", newText: "2" },
      undefined,
    );
    expect(await readFile(join(cwd, "a/b.txt"), "utf8")).toBe("one\n2\nthree");
  });

  it("refuses an ambiguous or missing edit", async () => {
    await writeFile(join(cwd, "f.txt"), "x x");
    const edit = createEditTool({ cwd });
    await expect(
      edit.execute("1", { path: "f.txt", oldText: "x", newText: "y" }, undefined),
    ).rejects.toThrow(/more than once/);
    await expect(
      edit.execute("1", { path: "f.txt", oldText: "z", newText: "y" }, undefined),
    ).rejects.toThrow(/not found/);
  });

  it("refuses paths outside the working folder unless allowed", async () => {
    await expect(
      createReadTool({ cwd }).execute("1", { path: "../etc/passwd" }, undefined),
    ).rejects.toThrow(/outside the working folder/);
  });
});

describe("read tool", () => {
  it("returns a big file in pages of about 50 kB", async () => {
    await writeFile(join(cwd, "big.txt"), Array(300).fill("x".repeat(1000)).join("\n"));
    const page = out(await createReadTool({ cwd }).execute("1", { path: "big.txt" }, undefined));
    expect(page.length).toBeLessThan(51_000);
    expect(page).toContain("showing lines 1-49 of 300");
  });
});

describe("bash tool", () => {
  it("returns output and exit code", async () => {
    const r = await createBashTool({ cwd }).execute(
      "1",
      { command: "echo hi; echo err >&2; exit 3" },
      undefined,
    );
    expect(out(r)).toContain("hi");
    expect(out(r)).toContain("err");
    expect(out(r)).toContain("Exit code: 3");
    expect(r.isError).toBe(true);
  });

  it("runs in the working folder", async () => {
    const r = await createBashTool({ cwd }).execute("1", { command: "pwd" }, undefined);
    expect(out(r)).toContain(cwd);
    expect(r.isError).toBe(false);
  });

  it("stops on abort", async () => {
    const controller = new AbortController();
    const running = createBashTool({ cwd }).execute(
      "1",
      { command: "sleep 10" },
      controller.signal,
    );
    setTimeout(() => controller.abort(), 50);
    const r = await running;
    expect(out(r)).toContain("aborted");
  });

  it("times out", async () => {
    const r = await createBashTool({ cwd }).execute(
      "1",
      { command: "sleep 5", timeout: 1 },
      undefined,
    );
    expect(out(r)).toContain("timed out");
  });
});

describe("design_scale tool", () => {
  it("returns scales from the rule engine", async () => {
    const r = await createDesignScaleTool().execute(
      "1",
      { spacingBase: 4, typeBase: 16, typeRatio: 1.25 },
      undefined,
    );
    expect(r.details).toMatchObject({ spacing: [0, 4, 8, 12, 16, 24, 32, 48, 64] });
    expect((r.details as { type: Record<number, number> }).type[0]).toBe(16);
  });
});

describe("component tools", () => {
  it("renders and checks a spec without a workspace", async () => {
    const tools = createComponentTools({});
    expect(tools.map((t) => t.name)).toEqual([
      "component_render",
      "component_check",
      "design_export",
    ]);
    const check = tools.find((t) => t.name === "component_check");
    const result = await check?.execute(
      "1",
      {
        spec: { name: "Tiny", kind: "button", label: "", icon: "only" },
        theme: { spacingBase: 2 },
      },
      undefined,
    );
    expect(out(result as { content: { text: string }[] })).toContain("target-size");
  });

  it("exports one component or every saved one as React", async () => {
    const run = (tools: ReturnType<typeof createComponentTools>, args: object) =>
      tools
        .find((t) => t.name === "design_export")
        ?.execute("1", args as never, undefined)
        .then((r) => Object.keys(r.details as object));
    const spec = { name: "Tag", kind: "badge", label: "New" };
    const stateless = createComponentTools({});
    expect(await run(stateless, {})).toEqual(["tokens.json", "tokens.css"]);
    expect(await run(stateless, { spec, react: true })).toEqual([
      "tokens.json",
      "tokens.css",
      "react/tag.tsx",
      "react/tag.css",
    ]);
    await expect(run(stateless, { react: true })).rejects.toThrow(/pass spec/);

    const tools = createComponentTools({ workspace: join(cwd, "diatomic") });
    await tools
      .find((t) => t.name === "component_save")
      ?.execute("1", { spec } as never, undefined);
    expect(await run(tools, {})).toEqual(["tokens.json", "tokens.css", "components.css"]);
    expect(await run(tools, { react: true })).toContain("react/tag.tsx");
    expect(await run(tools, { name: "Tag", react: true })).toContain("react/tag.css");

    // Saved instead of returned, so the model doesn't read and retype them.
    const saved = await tools
      .find((t) => t.name === "design_export")
      ?.execute("1", { react: true, save: true } as never, undefined);
    expect(out(saved as { content: { text: string }[] })).toBe(
      [
        "Wrote:",
        "diatomic/export/tokens.json",
        "diatomic/export/tokens.css",
        "diatomic/export/react/tag.tsx",
        "diatomic/export/react/tag.css",
      ].join("\n"),
    );
    expect(await readFile(join(cwd, "diatomic/export/react/tag.tsx"), "utf8")).toContain("Tag");
  });

  it("points to component_save for the spec's fields, and still checks them", async () => {
    const tools = createComponentTools({ workspace: join(cwd, "diatomic") });
    const check = tools.find((t) => t.name === "component_check");
    expect(JSON.stringify(check?.parameters).length).toBeLessThan(500);
    const spec = { name: "Tag", kind: "badge", label: "New", colour: "red" };
    await expect(check?.execute("1", { spec }, undefined)).rejects.toThrow(
      /colour is not a known property/,
    );
    await expect(
      check?.execute(
        "1",
        { spec: { name: "Tag", kind: "badge", label: "New" }, theme: { radius: "8" } },
        undefined,
      ),
    ).rejects.toThrow(/radius must be a number/);
  });

  it("saves to the workspace and reports the preview URL", async () => {
    const workspace = join(cwd, "diatomic");
    let changed = 0;
    const tools = createComponentTools({
      workspace,
      previewUrl: () => "http://127.0.0.1:4800/",
      onWorkspaceChange: async () => {
        changed++;
      },
    });
    const save = tools.find((t) => t.name === "component_save");
    const result = await save?.execute(
      "1",
      { spec: { name: "Primary button", kind: "button", label: "Save" } },
      undefined,
    );
    expect(out(result as { content: { text: string }[] })).toContain("#primary-button");
    expect(changed).toBe(1);
    const saved = JSON.parse(
      await readFile(join(workspace, "components", "primary-button.json"), "utf8"),
    );
    expect(saved).toMatchObject({ name: "Primary button", kind: "button" });
  });
});

describe("project tools", () => {
  it("scans the project's components and imports its tokens", async () => {
    await writeFile(join(cwd, "theme.css"), ":root { --brand-600: #2563eb; --spacing: 8px; }");
    await writeFile(
      join(cwd, "Button.tsx"),
      'export function Button(p: { variant?: "primary" | "ghost" }) { return null }',
    );
    const tools = createComponentTools({ workspace: join(cwd, "diatomic") });
    const scan = await tools.find((t) => t.name === "project_scan")?.execute("1", {}, undefined);
    expect(out(scan as { content: { text: string }[] })).toContain(
      "Button (Button.tsx) [variant: primary|ghost]",
    );
    const none = await tools
      .find((t) => t.name === "project_scan")
      ?.execute("1", { search: "card" }, undefined);
    expect(out(none as { content: { text: string }[] })).not.toContain("Button.tsx");
    const imported = await tools
      .find((t) => t.name === "project_import")
      ?.execute("2", {}, undefined);
    expect(out(imported as { content: { text: string }[] })).toContain("Saved the theme.");
    expect(out(imported as { content: { text: string }[] })).not.toContain("Button.tsx");
    const theme = JSON.parse(await readFile(join(cwd, "diatomic/theme.json"), "utf8"));
    expect(theme).toMatchObject({ seed: "#2563eb", spacingBase: 8 });
  });
});

describe("comment tools", () => {
  it("lists, replies to and resolves comments", async () => {
    const workspace = join(cwd, "diatomic");
    const tools = createComponentTools({ workspace });
    const byName = (name: string) => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`missing ${name}`);
      return tool;
    };
    const reply = byName("comment_reply");
    const list = byName("comments_list");
    const started = await reply.execute("1", { component: "card", text: "Check this" }, undefined);
    const id = (started.details as { comment: { id: string } }).comment.id;
    await reply.execute("2", { id, text: "Fixed the padding", resolved: true }, undefined);
    const open = await list.execute("3", {}, undefined);
    expect((open.details as { comments: unknown[] }).comments).toEqual([]);
    const all = await list.execute("4", { includeResolved: true }, undefined);
    expect((all.details as { comments: unknown[] }).comments[0]).toMatchObject({
      resolved: true,
      replies: [{ author: "Diatomic", text: "Fixed the padding" }],
    });
  });
});
