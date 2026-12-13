import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanContext } from "./context.js";
import { frameworkDetector } from "./frameworks.js";
import { scanProject } from "./infer.js";

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-fw-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

const pkg = (deps: Record<string, string>) => JSON.stringify({ dependencies: deps });

describe("framework detection", () => {
  it("gives .tsx files to Solid or Preact when the project uses them, else React", async () => {
    const solid = await project({ "package.json": pkg({ "solid-js": "1", react: "18" }) });
    const preact = await project({ "package.json": pkg({ preact: "10" }) });
    const compat = await project({ "package.json": pkg({ preact: "10", react: "18" }) });
    const none = await project({});
    const at = (root: string) => frameworkDetector(root).forFile(join(root, "src/Button.tsx"));
    expect(await at(solid)).toBe("solid");
    expect(await at(preact)).toBe("preact");
    expect(await at(compat)).toBe("react");
    expect(await at(none)).toBe("react");
    expect(await frameworkDetector(none).forFile(join(none, "a.vue"))).toBe("vue");
    expect(await frameworkDetector(none).forFile(join(none, "a.ts"))).toBeUndefined();
  });

  it("reads each monorepo package's own dependencies, over the root's", async () => {
    const root = await project({
      "package.json": pkg({ react: "18" }),
      "packages/app/package.json": pkg({ "solid-js": "1" }),
      "packages/app/src/Card.tsx": "export function Card() { return null }",
      "packages/web/src/Button.tsx": "export function Button() { return null }",
    });
    const scan = await scanProject(root);
    const by = Object.fromEntries(scan.components.map((c) => [c.name, c.framework]));
    expect(by).toEqual({ Card: "solid", Button: "react" });
    expect(scan.frameworks).toEqual(["react", "solid"]);
    expect((await scanContext(root)).frameworks).toEqual(["react", "solid"]);
  });
});
