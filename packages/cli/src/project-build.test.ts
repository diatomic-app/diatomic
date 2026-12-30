import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createBuildTools,
  detectPackageManager,
  hasBuildScript,
  runProjectBuild,
} from "./project-build.js";

async function makeProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "diatomic-build-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content, "utf8");
  }
  return dir;
}

describe("project-build", () => {
  it("detects package manager from lockfile", async () => {
    expect(detectPackageManager(await makeProject({ "pnpm-lock.yaml": "" }))).toBe("pnpm");
    expect(detectPackageManager(await makeProject({ "yarn.lock": "" }))).toBe("yarn");
    expect(detectPackageManager(await makeProject({ "bun.lock": "" }))).toBe("bun");
    expect(detectPackageManager(await makeProject({ "package.json": "{}" }))).toBe("npm");
  });

  it("checks whether package.json defines a script", async () => {
    const dir = await makeProject({
      "package.json": JSON.stringify({ scripts: { build: "echo ok", "build:ui": "echo ui" } }),
    });
    expect(hasBuildScript(dir)).toBe(true);
    expect(hasBuildScript(dir, "build:ui")).toBe(true);
    expect(hasBuildScript(dir, "missing")).toBe(false);
  });

  it("skips cleanly when no build script exists unless required", async () => {
    const dir = await makeProject({ "package.json": JSON.stringify({ name: "x" }) });
    const skipped = await runProjectBuild(dir);
    expect(skipped).toMatchObject({ ok: true, skipped: true, command: "" });
    const required = await runProjectBuild(dir, { requireScript: true });
    expect(required).toMatchObject({ ok: false, skipped: true, exitCode: 1 });
  });

  it("runs package.json build scripts and exposes project_build tool", async () => {
    const dir = await makeProject({
      "package.json": JSON.stringify({
        name: "x",
        scripts: {
          build: "node -e \"console.log('built-ok')\"",
          fail: "node -e \"console.error('boom'); process.exit(2)\"",
        },
      }),
    });
    const logs: string[] = [];
    const ok = await runProjectBuild(dir, { log: (line) => logs.push(line) });
    expect(ok.ok).toBe(true);
    expect(ok.command).toBe("npm run build");
    expect(ok.output).toContain("built-ok");
    expect(logs.some((l) => l.includes("built-ok"))).toBe(true);

    const [tool] = createBuildTools({ project: dir });
    expect(tool).toBeDefined();
    if (!tool) return;
    expect(tool.name).toBe("project_build");
    const good = await tool.execute("1", {});
    expect(good.isError).toBe(false);
    expect(good.content[0]).toMatchObject({ type: "text" });
    expect((good.content[0] as { text: string }).text).toContain("Build succeeded: npm run build");

    const bad = await tool.execute("2", { script: "fail" });
    expect(bad.isError).toBe(true);
    expect((bad.content[0] as { text: string }).text).toContain("Build failed (exit 2)");
    expect((bad.content[0] as { text: string }).text).toContain("boom");
  });
});
