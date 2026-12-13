import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanProject } from "../infer.js";
import { startPreview } from "../preview.js";
import { initWorkspace } from "../workspace.js";
import { buildLive, liveComponents, liveFrameHtml } from "./build.js";

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-live-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

// A tiny stand-in for React, enough for esbuild to bundle against: the build is what's tested
// here, not React. The real thing is checked by hand in a browser.
const FAKE_REACT = {
  "node_modules/react/package.json": JSON.stringify({ name: "react", main: "index.js" }),
  "node_modules/react/index.js":
    "export function createElement(){ return null }\nexport class Component {}",
  "node_modules/react/jsx-runtime.js":
    "export function jsx(){ return null }\nexport const jsxs = jsx",
  "node_modules/react-dom/package.json": JSON.stringify({ name: "react-dom" }),
  "node_modules/react-dom/client.js": "export function createRoot(){ return { render(){} } }",
};

const APP = {
  ...FAKE_REACT,
  "src/styles/tokens.css": ":root { --brand: #2563eb }",
  "src/app/globals.css": '@import "../styles/tokens.css";\nbody { background: var(--brand) }',
  "src/components/button.tsx": `const buttonVariants = cva("", { variants: { variant: { solid: "", ghost: "" } } });
export function Button(p: { children?: unknown }) { return <button className={buttonVariants({})}>{p.children as string}</button> }`,
  "src/components/button.stories.tsx":
    'import { Button } from "./button";\nexport default { component: Button };\nexport const Solid = {};',
  "src/components/card.tsx": `export function Card() { return <div /> }
export function CardTitle() { return <h3 /> }`,
  "src/app/page.tsx": "export default function Home() { return <main /> }",
  "src/components/broken.tsx": `import { nope } from "not-installed";
export function Broken() { return <div>{nope}</div> }`,
};

describe("live rendering", () => {
  it("picks the component each file is about, with its parts and stories", async () => {
    const scan = await scanProject(await project(APP));
    const found = liveComponents(scan, new Set(), [
      { route: "/", file: "src/app/page.tsx", router: "next-app" },
    ]);
    expect(found.map((c) => c.name)).toEqual(["Broken", "Button", "Card", "/"]);
    expect(found.find((c) => c.route === "/")?.slug).toBe("page-home");
    const card = found.find((c) => c.name === "Card");
    expect(card?.parts).toEqual(["CardTitle"]);
    const button = found.find((c) => c.name === "Button");
    expect(button?.stories).toBe("src/components/button.stories.tsx");
    expect(button?.props).toEqual({ variant: ["solid", "ghost"] });
    // A slug a Diatomic spec already uses gets a suffix.
    expect(liveComponents(scan, new Set(["card"])).find((c) => c.name === "Card")?.slug).toBe(
      "card-app",
    );
  });

  it("bundles each component, isolates one that won't bundle, and builds the CSS", async () => {
    const build = await buildLive(await scanProject(await project(APP)));
    const broken = build.components.find((c) => c.name === "Broken");
    expect(broken?.error).toMatch(/not-installed/);
    expect(build.components.filter((c) => c.error)).toHaveLength(1);
    expect(build.assets.has("button.js")).toBe(true);
    expect(build.assets.has("card.js")).toBe(true);
    expect(build.cssEntry).toBe("src/app/globals.css");
    const css = String(build.assets.get("app.css")?.body);
    expect(css).toContain("--brand: #2563eb");
    const html = liveFrameHtml(build, "button") ?? "";
    expect(html).toContain('<script type="module" src="/live/button.js">');
    expect(html).toContain('href="/live/app.css"');
    expect(liveFrameHtml(build, "broken")).toBeUndefined();
  });

  it("says React isn't installed instead of failing", async () => {
    const { "node_modules/react/index.js": _, ...noReact } = APP;
    const files = Object.fromEntries(
      Object.entries(noReact).filter(([k]) => !k.startsWith("node_modules")),
    );
    const build = await buildLive(await scanProject(await project(files)));
    expect(build.components.every((c) => /React isn't installed/.test(c.error ?? ""))).toBe(true);
  });

  it("leaves out pages and components of frameworks it doesn't render yet", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "solid-js": "1" } }),
      "src/routes/index.tsx": "export default function Home() { return null }",
      "src/Button.tsx": "export function Button() { return null }",
    });
    const scan = await scanProject(root);
    expect(scan.components.every((c) => c.framework === "solid")).toBe(true);
    const build = await buildLive(scan, {
      pages: [{ route: "/", file: "src/routes/index.tsx", router: "routes" }],
    });
    expect(build.components).toEqual([]);
  });

  it("serves the frames to the sandbox and shows them on the canvas", async () => {
    const root = await project(APP);
    await initWorkspace(join(root, "diatomic"));
    const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
    const fetch = (path: string) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((done) => {
        get(new URL(path, preview.url), (res) => {
          let body = "";
          res.on("data", (d) => {
            body += d;
          });
          res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body }));
        });
      });
    try {
      const page = await fetch("/");
      // The starter specs already use "button", so the project's Button gets its own slug.
      expect(page.body).toContain('class="frame app" data-slug="button-app"');
      expect(page.body).toContain('sandbox="allow-scripts"');
      expect(page.body).toContain('data-kind="page"');
      expect(page.body).toContain("not-installed");
      const frame = await fetch("/live/frame/button-app");
      expect(frame.status).toBe(200);
      expect(frame.headers["access-control-allow-origin"]).toBe("*");
      expect((await fetch("/live/button-app.js")).status).toBe(200);
      expect((await fetch("/live/nope.js")).status).toBe(404);

      // The agent's edits light up the frame they change.
      const events = await new Promise<string>((done) => {
        get(new URL("/events", preview.url), (res) => {
          let text = "";
          res.on("data", (d) => {
            text += d;
            if (text.includes("event: agent")) {
              res.destroy();
              done(text);
            }
          });
          setTimeout(() => {
            preview.agentActivity({
              tool: "edit",
              args: { path: join(root, "src/components/button.tsx") },
              done: false,
            });
          }, 50);
        });
      });
      expect(events).toContain('"slugs":["button-app"]');
      expect(events).toContain('"done":false');
    } finally {
      await preview.close();
    }
  });
});
