import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanProject } from "../infer.js";
import { startPreview } from "../preview.js";
import { initWorkspace } from "../workspace.js";
import { indexLive, jsxFrameworkOf } from "./build.js";

const require = createRequire(import.meta.url);
const real = (name: string) => dirname(require.resolve(`${name}/package.json`));

async function project(files: Record<string, string>, packages: string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-jsx-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  await mkdir(join(root, "node_modules"), { recursive: true });
  for (const name of packages) await symlink(real(name), join(root, "node_modules", name));
  return root;
}

const BUTTON = `export function Button(props: { variant?: "solid" | "ghost"; children?: any }) {
  return <button class={props.variant}>{props.children}</button>;
}`;

const fetchText = (url: string) =>
  new Promise<{ status: number; body: string }>((done) => {
    get(url, (res) => {
      let body = "";
      res.on("data", (d) => {
        body += d;
      });
      res.on("end", () => done({ status: res.statusCode ?? 0, body }));
    });
  });

/** Start the preview and return the frames' origin, the page and a stop function. */
async function frames(root: string) {
  await initWorkspace(join(root, "diatomic"));
  const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
  const page = await fetchText(preview.url);
  const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(page.body)?.[1];
  return { origin, page: page.body, stop: () => preview.close() };
}

describe("Solid and Preact", () => {
  it("picks one JSX framework per project, the one most components use", () => {
    const c = (framework: "react" | "solid" | "preact") => ({ framework });
    expect(jsxFrameworkOf([])).toBe("react");
    expect(jsxFrameworkOf([c("solid"), c("solid"), c("react")])).toBe("solid");
    expect(jsxFrameworkOf([c("solid"), c("react")])).toBe("react");
  });

  it("says why a component of a second JSX framework isn't rendered", async () => {
    const root = await project(
      {
        "package.json": JSON.stringify({ dependencies: { react: "19", "react-dom": "19" } }),
        "web/A.tsx": "export function A() { return null }",
        "web/B.tsx": "export function B() { return null }",
        "kit/package.json": JSON.stringify({ dependencies: { "solid-js": "1" } }),
        "kit/Chip.tsx": "export function Chip() { return null }",
      },
      [],
    );
    for (const [name, version] of [
      ["react-dom", "19.0.0"],
      ["solid-js", "1.9.0"],
    ]) {
      await mkdir(join(root, "node_modules", name as string), { recursive: true });
      await writeFile(
        join(root, "node_modules", name as string, "package.json"),
        JSON.stringify({ name, version }),
      );
    }
    const build = await indexLive(await scanProject(root));
    expect(build.components.find((x) => x.name === "Chip")?.error).toMatch(
      /one JSX framework per project, React here/,
    );
    expect(build.components.find((x) => x.name === "A")?.error).toBeUndefined();
  });

  it("compiles Solid components with Solid's compiler", async () => {
    const root = await project(
      {
        "package.json": JSON.stringify({ dependencies: { "solid-js": "1.9.0" } }),
        "src/Button.tsx": BUTTON,
      },
      ["solid-js"],
    );
    const { origin, page, stop } = await frames(root);
    try {
      expect(page).toContain('data-slug="button-app"');
      const entry = await fetchText(`${origin}/@diatomic/entry/button-app`);
      expect(entry.body).toContain("mountSolid");
      const button = await fetchText(`${origin}/src/Button.tsx`);
      expect(button.status).toBe(200);
      // Solid compiles JSX to DOM templates from solid-js/web (pre-bundled as solid-js_web).
      expect(button.body).toMatch(/solid-js[_/]web/);
      expect(button.body).not.toContain("react");
    } finally {
      await stop();
    }
  });

  it("compiles Preact components with Preact's JSX, mounted through preact/compat", async () => {
    const root = await project(
      {
        "package.json": JSON.stringify({ dependencies: { preact: "10.29.0" } }),
        "src/Button.tsx": BUTTON,
      },
      ["preact"],
    );
    const { origin, stop } = await frames(root);
    try {
      const entry = await fetchText(`${origin}/@diatomic/entry/button-app`);
      expect(entry.body).toMatch(/preact[_/]compat/);
      const button = await fetchText(`${origin}/src/Button.tsx`);
      expect(button.status).toBe(200);
      expect(button.body).toMatch(/preact/);
      expect(button.body).not.toMatch(/from "\/[^"]*react[/"]/);
    } finally {
      await stop();
    }
  });
});
