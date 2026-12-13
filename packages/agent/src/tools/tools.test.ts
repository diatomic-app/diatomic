import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createBashTool,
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
