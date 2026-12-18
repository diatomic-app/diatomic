import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChecks } from "./commands/doctor.js";
import { serverCommand, setupAgent } from "./commands/setup.js";

async function project(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-setup-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

describe("diatomic setup", () => {
  it("adds Diatomic to Claude Code's .mcp.json, keeping other servers, and skills", async () => {
    const root = await project({ ".mcp.json": JSON.stringify({ mcpServers: { other: {} } }) });
    const changes = await setupAgent(root, "claude");
    expect(changes.map((c) => c.status)).toEqual(["added", "added", "added"]);
    const json = JSON.parse(await readFile(join(root, ".mcp.json"), "utf8"));
    expect(Object.keys(json.mcpServers)).toEqual(["other", "diatomic"]);
    expect(json.mcpServers.diatomic.args).toContain("mcp");
    expect(await readFile(join(root, ".claude/skills/diatomic/SKILL.md"), "utf8")).toMatch(
      /name: diatomic/,
    );
    expect(
      await readFile(join(root, ".claude/skills/diatomic-brand-guidelines/SKILL.md"), "utf8"),
    ).toMatch(/name: diatomic-brand-guidelines/);
    expect((await setupAgent(root, "claude")).every((c) => c.status === "already")).toBe(true);
  });

  it("appends to Codex's config.toml and writes OpenCode's config", async () => {
    const root = await project({ ".codex/config.toml": 'model = "x"' });
    await setupAgent(root, "codex");
    expect(await readFile(join(root, ".codex/config.toml"), "utf8")).toBe(
      'model = "x"\n\n[mcp_servers.diatomic]\ncommand = "npx"\nargs = ["-y","@diatomic-app/cli","mcp"]\n',
    );
    await setupAgent(root, "opencode");
    const oc = JSON.parse(await readFile(join(root, "opencode.json"), "utf8"));
    expect(oc.mcp.diatomic).toMatchObject({ type: "local", enabled: true });
    expect(oc.$schema).toBe("https://opencode.ai/config.json");
  });

  it("starts npm's copy, or this build when run from a clone", () => {
    expect(serverCommand("/home/a/.npm/_npx/1/node_modules/.bin/diatomic", "")[0]).toBe("npx");
    expect(
      serverCommand(
        "/home/a/.diatomic/cli/lib/node_modules/@diatomic-app/cli/dist/main.js",
        "/home/a/.diatomic/bin/diatomic",
      ),
    ).toEqual(["/home/a/.diatomic/bin/diatomic", "mcp"]);
    expect(serverCommand("/usr/lib/node_modules/@diatomic-app/cli/dist/main.js")[0]).toBe("npx");
    expect(serverCommand("/src/diatomic/packages/cli/dist/main.js")).toEqual([
      "node",
      "/src/diatomic/packages/cli/dist/main.js",
      "mcp",
    ]);
  });

  it("leaves a broken config alone", async () => {
    const root = await project({ ".mcp.json": "{ nope" });
    await expect(setupAgent(root, "claude")).rejects.toThrow(/isn't valid JSON/);
    expect(await readFile(join(root, ".mcp.json"), "utf8")).toBe("{ nope");
  });
});

describe("diatomic doctor", () => {
  it("says what blocks the preview", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { react: "19" } }),
      "src/components/Button.tsx": "export function Button() { return <button /> }",
    });
    const checks = await runChecks(root, { port: 0, host: "127.0.0.1", nodeVersion: "20.1.0" });
    const text = checks.map((c) => `${c.level} ${c.text}`);
    expect(text).toContain("fail Node.js 20.1.0 is too old");
    expect(text).toContain("fail The project's dependencies aren't installed");
    expect(text.some((t) => /^fail React isn't installed/.test(t))).toBe(true);
    expect(text).toContain("warn No frame wrapper (diatomic/preview.tsx)");
    expect(text).toContain("warn Not set up for a coding agent yet");
  });
});
