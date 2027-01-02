import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanProject } from "../infer.js";
import { startPreview } from "../preview.js";
import { initWorkspace } from "../workspace.js";
import { indexLive, liveComponents } from "./build.js";
import { tsconfigAliases } from "./server.js";

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-live-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

// A tiny stand-in for React, enough for Vite to compile against: serving the frames is what's
// tested here, not React. The real thing is checked by hand in a browser.
const FAKE_REACT = {
  "node_modules/react/package.json": JSON.stringify({ name: "react", main: "index.js" }),
  "node_modules/react/index.js":
    "export function createElement(){ return null }\nexport class Component {}",
  "node_modules/react/jsx-runtime.js":
    "export function jsx(){ return null }\nexport const jsxs = jsx",
  "node_modules/react/jsx-dev-runtime.js": "export function jsxDEV(){ return null }",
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

  it("indexes what to render, with the global CSS and a stable version", async () => {
    const root = await project(APP);
    const build = await indexLive(await scanProject(root));
    expect(build.cssEntry).toBe("src/app/globals.css");
    expect(build.components.map((c) => c.name).sort()).toEqual([
      "Broken",
      "Button",
      "Card",
      "Home",
    ]);
    expect(build.components.every((c) => c.framework === "react" && !c.error)).toBe(true);
    expect((await indexLive(await scanProject(root))).version).toBe(build.version);
  });

  it("reads path aliases from tsconfig, comments and all, skipping @types overrides", async () => {
    const root = await project({
      "tsconfig.json": `{
  // aliases
  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], "ui": ["./src/ui/index.ts"], "react": ["./node_modules/@types/react"], }, },
}`,
    });
    const aliases = await tsconfigAliases(root);
    expect(aliases).toHaveLength(2);
    const at = aliases[0] as { find: RegExp; replacement: string };
    expect("@/components/button".replace(at.find, at.replacement)).toBe(
      join(root, "src/components/button"),
    );
    expect(aliases[1]).toEqual({ find: "ui", replacement: join(root, "src/ui/index.ts") });
  });

  it("follows local tsconfig extends chains for path aliases", async () => {
    const root = await project({
      "tsconfig.base.json": `{
  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }
}`,
      "tsconfig.json": `{
  "extends": "./tsconfig.base.json",
  "compilerOptions": { "paths": { "~/*": ["./lib/*"] } }
}`,
    });
    const aliases = await tsconfigAliases(root);
    expect(aliases).toHaveLength(1);
    const tilde = aliases[0] as { find: RegExp; replacement: string };
    expect("~/utils".replace(tilde.find, tilde.replacement)).toBe(join(root, "lib/utils"));
  });

  it("changes only the affected component's version when its examples change", async () => {
    const root = await project(APP);
    const scan = await scanProject(root);
    const before = await indexLive(scan);
    const after = await indexLive(scan, {
      examples: [
        {
          file: "src/components/card.tsx",
          examples: [{ name: "With title", props: { title: "Hello" } }],
        },
      ],
    });
    const cardBefore = before.components.find((c) => c.name === "Card");
    const cardAfter = after.components.find((c) => c.name === "Card");
    const buttonBefore = before.components.find((c) => c.name === "Button");
    const buttonAfter = after.components.find((c) => c.name === "Button");
    expect(cardAfter?.version).not.toBe(cardBefore?.version);
    expect(buttonAfter?.version).toBe(buttonBefore?.version);
  });

  it("says React isn't installed instead of failing", async () => {
    const { "node_modules/react/index.js": _, ...noReact } = APP;
    const files = Object.fromEntries(
      Object.entries(noReact).filter(([k]) => !k.startsWith("node_modules")),
    );
    const build = await indexLive(await scanProject(await project(files)));
    expect(build.components.every((c) => /React isn't installed/.test(c.error ?? ""))).toBe(true);
  });

  it("says a framework isn't installed, for its pages and components alike", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "solid-js": "1" } }),
      "src/routes/index.tsx": "export default function Home() { return null }",
      "src/Button.tsx": "export function Button() { return null }",
    });
    const scan = await scanProject(root);
    expect(scan.components.every((c) => c.framework === "solid")).toBe(true);
    const build = await indexLive(scan, {
      pages: [{ route: "/", file: "src/routes/index.tsx", router: "routes" }],
    });
    expect(build.components.map((c) => c.route ?? c.name).sort()).toEqual(["/", "Button"]);
    expect(build.components.every((c) => /Solid isn't installed/.test(c.error ?? ""))).toBe(true);
  });

  it("serves the frames from their own Vite origin, and shows each one's errors", async () => {
    const root = await project(APP);
    await initWorkspace(join(root, "diatomic"));
    const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
    const fetch = (path: string, base = preview.url) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((done) => {
        get(new URL(path, base), (res) => {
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
      expect(page.body).toContain('class="frame app" hidden data-slug="button-app"');
      expect(page.body).toContain('sandbox="allow-scripts allow-same-origin"');
      expect(page.body).toContain('data-kind="page"');
      const src = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\/button-app\?v=(\w+)"/.exec(
        page.body,
      );
      expect(src).not.toBeNull();
      const origin = src?.[1] as string;
      const frameVersion = src?.[2] as string;
      expect(origin).not.toBe(new URL(preview.url).origin);

      const frame = await fetch("/__diatomic/frame/button-app", origin);
      expect(frame.status).toBe(200);
      expect(frame.headers["access-control-allow-origin"]).toBeUndefined();
      expect(frame.body).toContain("/@vite/client");
      expect(frame.body).toContain(`src="/@diatomic/entry/button-app?v=${frameVersion}"`);
      const entry = await fetch("/@diatomic/entry/button-app", origin);
      expect(entry.status).toBe(200);
      expect(entry.body).toContain("/src/components/button.stories.tsx");
      expect(entry.body).toContain("/src/app/globals.css");
      expect((await fetch("/src/components/button.tsx", origin)).status).toBe(200);
      const broken = await fetch(
        `/__diatomic/error?url=${encodeURIComponent("/src/components/broken.tsx")}`,
        origin,
      );
      expect(broken.body).toContain("not-installed");
      expect((await fetch("/__diatomic/frame/nope", origin)).status).toBe(404);
      // The old same-origin frame routes are gone.
      expect((await fetch("/live/frame/button-app")).status).toBe(404);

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

      // An open frame also says so when a file it uses changes, here the global stylesheet. A new
      // component is named, for the page to open.
      const changes = (path: string, content: string) =>
        new Promise<string>((done) => {
          get(new URL("/events", preview.url), (res) => {
            let text = "";
            res.on("data", (d) => {
              text += d;
              const event = /event: changed\ndata: (.*)\n/.exec(text)?.[1];
              if (event === undefined) return;
              res.destroy();
              done(event);
            });
            setTimeout(() => void writeFile(join(root, path), content), 50);
          });
        });
      expect(JSON.parse(await changes("src/app/globals.css", "body { color: red }"))).toEqual({
        slugs: [],
        also: ["button-app"],
      });
      expect(
        JSON.parse(
          await changes(
            "src/components/fresh.tsx",
            "export function Fresh() { return <p>Fresh</p> }",
          ),
        ),
      ).toEqual({ slugs: ["fresh"], also: [] });
    } finally {
      await preview.close();
    }
  });
});

describe("frame errors", () => {
  it("keeps serving when the project's PostCSS setup is broken, and says why", async () => {
    const root = await project({
      ...APP,
      "postcss.config.mjs": 'export default { plugins: { "not-a-postcss-plugin": {} } };',
    });
    await initWorkspace(join(root, "diatomic"));
    const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
    const text = (url: string) =>
      new Promise<{ status: number; body: string }>((done) => {
        get(url, (res) => {
          let body = "";
          res.on("data", (d) => {
            body += d;
          });
          res.on("end", () => done({ status: res.statusCode ?? 0, body }));
        });
      });
    try {
      const page = await text(preview.url);
      const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(page.body)?.[1];
      expect((await text(`${origin}/__diatomic/frame/button-app`)).status).toBe(200);
      const why = await text(
        `${origin}/__diatomic/error?url=${encodeURIComponent("/src/app/globals.css")}`,
      );
      expect(why.body).toMatch(/PostCSS|not-a-postcss-plugin/);
      expect((await text(preview.url)).status).toBe(200);
    } finally {
      await preview.close();
    }
  });

  it("says common build errors plainly", async () => {
    const { plainError } = await import("./frame-core.js");
    expect(
      plainError('[vite] Preprocessor dependency "sass-embedded" not found. Did you install it?'),
    ).toBe(
      "These styles need sass-embedded, which isn't installed. Install it in your project: npm install -D sass-embedded",
    );
    expect(plainError('Failed to resolve import "x" from "a.tsx"')).toMatch(
      /^It imports "x", which/,
    );
    expect(plainError("Unexpected token")).toBe("Unexpected token");
  });
});

describe("frame sizing", () => {
  it("offers desktop, tablet and mobile window sizes for pages", async () => {
    const { BROWSER, DEVICES } = await import("./frame-core.js");
    expect(DEVICES.desktop).toEqual(BROWSER);
    expect(DEVICES.tablet).toEqual({ width: 768, height: 1024 });
    expect(DEVICES.mobile).toEqual({ width: 390, height: 844 });
  });

  it("stops a component frame whose content is sized by the window", async () => {
    const { BROWSER, resetStableHeight, stableHeight } = await import("./frame-core.js");
    expect(BROWSER).toEqual({ width: 1280, height: 800 });
    resetStableHeight();
    // 100vh plus a 40px bar: each time the frame grows, the content grows as much.
    expect(stableHeight(160, 120)).toBe(160);
    expect(stableHeight(200, 160)).toBe(480);
    expect(stableHeight(520, 480)).toBe(480);
    resetStableHeight();
    // Ordinary content keeps its own height as the frame fits it.
    expect(stableHeight(300, 120)).toBe(300);
    expect(stableHeight(300, 300)).toBe(300);
    expect(stableHeight(320, 300)).toBe(320);
  });

  it("stops a frame whose content flips between two sizes as the frame resizes", async () => {
    const { resetStableHeight, stableSize } = await import("./frame-core.js");
    resetStableHeight();
    const view = { width: 320, height: 120 };
    const A = { width: 528, height: 740 };
    const B = { width: 1100, height: 1067 };
    expect(stableSize(A, view, 0)).toEqual(A);
    expect(stableSize(B, { width: 530, height: 740 }, 66)).toEqual(B);
    expect(stableSize(A, { width: 1102, height: 1067 }, 132)).toEqual(B);
    expect(stableSize(A, { width: 1102, height: 1067 }, 198)).toEqual(B);
    // Someone opening and closing something, seconds apart, isn't a loop.
    resetStableHeight();
    expect(stableSize(A, view, 0)).toEqual(A);
    expect(stableSize(B, view, 2000)).toEqual(B);
    expect(stableSize(A, view, 4000)).toEqual(A);
  });

  it("lets a frame grow and shrink when the person opens and closes something quickly", async () => {
    const { noteInteraction, resetStableHeight, stableSize } = await import("./frame-core.js");
    resetStableHeight();
    const view = { width: 320, height: 120 };
    const closed = { width: 320, height: 120 };
    const open = { width: 320, height: 360 };
    expect(stableSize(closed, view, 0)).toEqual(closed);
    noteInteraction(100);
    expect(stableSize(open, view, 150)).toEqual(open);
    noteInteraction(400);
    // Back to the first size within a second: a loop would freeze here, a person mustn't.
    expect(stableSize(closed, { width: 320, height: 360 }, 450)).toEqual(closed);
    noteInteraction(700);
    expect(stableSize(open, view, 750)).toEqual(open);
  });

  it("unfreezes a frame the loop guard stopped once the person interacts", async () => {
    const { noteInteraction, resetStableHeight, stableHeight } = await import("./frame-core.js");
    resetStableHeight();
    expect(stableHeight(160, 120)).toBe(160);
    expect(stableHeight(200, 160)).toBe(480);
    noteInteraction();
    expect(stableHeight(700, 480)).toBe(700);
  });

  it("keeps a viewport-bound component frozen when clicking does not change its offset", async () => {
    const { noteInteraction, resetStableHeight, stableSize } = await import("./frame-core.js");
    resetStableHeight();
    // e.g. App with min-h-svh inside .dt-grid (48px vertical padding).
    expect(stableSize({ width: 400, height: 848 }, { width: 1280, height: 800 }, 0)).toEqual({
      width: 400,
      height: 848,
    });
    expect(stableSize({ width: 400, height: 896 }, { width: 1280, height: 848 }, 66)).toEqual({
      width: 400,
      height: 848,
    });
    // Clicking inside the frame (pointerdown/pointerup) must not let it grow by +48px each time.
    noteInteraction(100);
    expect(stableSize({ width: 400, height: 896 }, { width: 1280, height: 848 }, 160)).toEqual({
      width: 400,
      height: 848,
    });
    noteInteraction(200);
    expect(stableSize({ width: 400, height: 896 }, { width: 1280, height: 848 }, 260)).toEqual({
      width: 400,
      height: 848,
    });
  });

  it("makes room for menus and dialogs drawn outside the content", async () => {
    const { contentSize } = await import("./frame-core.js");
    const box = (left: number, top: number, width: number, height: number) => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    const el = (attrs: Record<string, string> = {}, style: Record<string, string> = {}) =>
      ({
        hasAttribute: (name: string) => name in attrs,
        style: { top: "", transform: "", ...style },
      }) as unknown as Element;
    const grid = box(0, 0, 200, 40);
    const viewport = { width: 202, height: 40 };
    // No overlays: just the content.
    expect(contentSize(grid, [], viewport)).toEqual({ width: 200, height: 40 });
    // A menu opened under its trigger: the frame reaches the menu's bottom edge.
    const menu = el(
      { "data-radix-popper-content-wrapper": "" },
      { transform: "translate(0, 44px)" },
    );
    expect(
      contentSize(grid, [{ box: box(0, 44, 180, 220), position: "fixed", el: menu }], viewport),
    ).toEqual({
      width: 200,
      height: 272,
    });
    // A centred dialog and its full-window backdrop: room for the dialog, the backdrop ignored.
    const dialog = el();
    const backdrop = el();
    expect(
      contentSize(
        grid,
        [
          { box: box(0, 0, 202, 40), position: "fixed", el: backdrop },
          { box: box(-100, -150, 400, 340), position: "fixed", el: dialog },
        ],
        viewport,
      ),
    ).toEqual({ width: 464, height: 404 });
    // Hidden or empty overlays don't count.
    expect(
      contentSize(grid, [{ box: box(0, 0, 0, 0), position: "absolute", el: el() }], viewport),
    ).toEqual({
      width: 200,
      height: 40,
    });
    // An absolutely positioned icon inside an input (within the grid bounds) doesn't inflate size.
    expect(
      contentSize(grid, [{ box: box(180, 10, 16, 16), position: "absolute", el: el() }], viewport),
    ).toEqual({
      width: 200,
      height: 40,
    });
  });

  it("shifts the grid for left/top-overflowing dropdowns and sizes inner modals", async () => {
    const { contentLayout } = await import("./frame-core.js");
    const box = (left: number, top: number, width: number, height: number) => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    const el = () =>
      ({
        hasAttribute: () => false,
        style: { top: "", transform: "" },
      }) as unknown as Element;
    const viewport = { width: 240, height: 120 };
    // Right-aligned dropdown extending left of the grid (e.g. AccountPicker):
    // grid is 0..188, dropdown is -156..164 (width 320, bottom 280).
    const first = contentLayout(
      box(0, 0, 188, 60),
      [{ box: box(-156, 44, 320, 236), position: "absolute", el: el() }],
      viewport,
    );
    expect(first).toEqual({ width: 352, height: 288, shiftX: 164, shiftY: 0 });
    // After applying shiftX=164 to the root, grid moves to 164..352 and dropdown to 8..328.
    // The computed layout must stay identical (zero oscillation).
    const afterShift = contentLayout(
      box(164, 0, 188, 60),
      [{ box: box(8, 44, 320, 236), position: "absolute", el: el() }],
      { width: 352, height: 288 },
    );
    expect(afterShift).toEqual(first);
    // Inner modal panel inside a fixed inset-0 backdrop:
    expect(
      contentLayout(
        box(0, 0, 200, 40),
        [{ box: box(10, 10, 440, 320), position: "modal", el: el() }],
        viewport,
      ),
    ).toEqual({ width: 504, height: 384, shiftX: 0, shiftY: 0 });
  });

  it("runs a component in a browser-sized window, and fits the window to a dialog", async () => {
    const { componentWindow, contentSize, setDevice } = await import("./frame-core.js");
    const box = (left: number, top: number, width: number, height: number) => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    const el = { hasAttribute: () => false, style: { top: "", transform: "" } } as never;
    const browser = { width: 1280, height: 800 };
    const small = { width: 240, height: 100 };
    // However small the component, media queries and vh see a real window.
    expect(componentWindow(small, [], browser)).toEqual(browser);
    expect(componentWindow({ width: 1100, height: 2000 }, [], browser)).toEqual({
      width: 1280,
      height: 2000,
    });
    // A menu under its trigger stays where it is, so the window does too.
    const menu = { box: box(24, 60, 320, 236), position: "absolute", el };
    expect(componentWindow(small, [menu], browser)).toEqual(browser);
    // A backdrop is as big as any window; the dialog on it is centred in the window.
    const backdrop = { box: box(0, 0, 1280, 800), position: "fixed", el };
    expect(componentWindow(small, [backdrop], browser)).toEqual(browser);
    const dialog = { box: box(440, 250, 400, 300), position: "modal", el };
    expect(componentWindow(small, [backdrop, dialog], browser)).toEqual(small);
    // A side panel as tall as the window has a real window's height, whatever the frame's is.
    for (const height of [800, 300]) {
      const panel = { box: box(1000, 0, 280, height), position: "fixed", el };
      expect(contentSize(box(0, 0, 200, 40), [panel], { width: 1280, height })).toEqual({
        width: 344,
        height: 800,
      });
    }
    try {
      setDevice({ width: 390, height: 844 }, "mobile");
      expect(componentWindow({ width: 390, height: 100 }, [], browser)).toEqual({
        width: 390,
        height: 844,
      });
    } finally {
      setDevice(browser, "desktop");
    }
  });

  it("ignores opacity: 0 overlays so hidden fixed pills don't trigger responsive oscillation", async () => {
    const { isHiddenOverlayStyle } = await import("./frame-core.js");
    expect(isHiddenOverlayStyle({ display: "none", visibility: "visible", opacity: "1" })).toBe(
      true,
    );
    expect(isHiddenOverlayStyle({ display: "flex", visibility: "hidden", opacity: "1" })).toBe(
      true,
    );
    expect(
      isHiddenOverlayStyle({ display: "inline-flex", visibility: "visible", opacity: "0" }),
    ).toBe(true);
    expect(
      isHiddenOverlayStyle({ display: "inline-flex", visibility: "visible", opacity: "1" }),
    ).toBe(false);
    expect(isHiddenOverlayStyle({ display: "block", visibility: "visible", opacity: "0.5" })).toBe(
      false,
    );
  });

  it("stops a width feedback loop when a full-width component grows with the viewport", async () => {
    const { resetStableHeight, stableSize } = await import("./frame-core.js");
    resetStableHeight();
    expect(stableSize({ width: 320, height: 80 }, { width: 320, height: 120 }, 0)).toEqual({
      width: 320,
      height: 80,
    });
    expect(stableSize({ width: 322, height: 80 }, { width: 322, height: 120 }, 60)).toEqual({
      width: 320,
      height: 80,
    });
    // Stays frozen on subsequent reports.
    expect(stableSize({ width: 324, height: 80 }, { width: 324, height: 120 }, 120)).toEqual({
      width: 320,
      height: 80,
    });
  });
});

describe("global styles", () => {
  it("loads the styles the app shell and entry load, in order", async () => {
    const root = await project({
      "src/main.ts":
        'import "./assets/reset.css";\nimport { createApp } from "vue";\nimport "/src/theme.scss";',
      "src/App.vue":
        '<template><RouterView /></template>\n<style lang="scss">@use "scss/style.scss";</style>\n<style scoped>.x{}</style>',
      "src/routes/+layout.svelte": '<script>import "../app.css";</script><slot />',
      "src/assets/reset.css": "",
      "src/theme.scss": "",
      "src/app.css": "",
    });
    const { globalStyles } = await import("./build.js");
    expect(await globalStyles(root, "src/app.css")).toEqual([
      "src/assets/reset.css",
      "src/theme.scss",
      "src/App.vue?vue&type=style&index=0&lang.scss",
      "src/app.css",
    ]);
  });
});

describe("pages in their app layout", () => {
  it("finds each router's layout and shows pages in it unless set to show alone", async () => {
    const { shellFor } = await import("./build.js");
    const root = await project({
      "src/App.vue": "<template><RouterView /></template>",
      "app/layout.tsx": "export default function L({ children }) { return children }",
      "pages/_app.tsx": "export default function A({ Component }) { return <Component /> }",
      "src/routes/+layout.svelte": "{@render children()}",
    });
    expect(shellFor(root, "vue", "nuxt")).toBe("src/App.vue");
    expect(shellFor(root, "react", "next-app")).toBe("app/layout.tsx");
    expect(shellFor(root, "react", "next-pages")).toBe("pages/_app.tsx");
    expect(shellFor(root, "svelte", "sveltekit")).toBe("src/routes/+layout.svelte");
    expect(shellFor(root, "react", "routes")).toBeUndefined();

    const app = await project({
      ...APP,
      "src/app/layout.tsx": "export default function L({ children }) { return children }",
    });
    await initWorkspace(join(app, "diatomic"));
    const preview = await startPreview({ root: join(app, "diatomic"), port: 0 });
    const text = (url: string) =>
      new Promise<string>((done) => {
        get(url, (res) => {
          let body = "";
          res.on("data", (d) => {
            body += d;
          });
          res.on("end", () => done(body));
        });
      });
    try {
      // In its layout by default; "Show page alone" saves it in layout.json.
      const before = await text(preview.url);
      expect(before).toContain('data-shell="src/app/layout.tsx"');
      expect(before).toMatch(/page-home\?v=\w+(&#38;|&amp;|&)shell(?:=1)?/);
      expect(before).toContain('<span class="tag">In layout</span>');
      const { saveLayout } = await import("../workspace.js");
      await saveLayout(join(app, "diatomic"), {
        arrange: "grid",
        frames: {},
        expanded: [],
        alone: ["page-home"],
      });
      const alone = await text(preview.url);
      expect(alone).not.toMatch(/page-home\?v=\w+(&#38;|&amp;)shell=1/);
      const after = before;
      const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(after)?.[1];
      const frameHtml = await text(`${origin}/__diatomic/frame/page-home?shell=1`);
      expect(frameHtml).toMatch(/\/@diatomic\/entry\/page-home\?v=[^"]+&shell/);
      // In its layout, a page isn't inset; shown alone, it is.
      expect(frameHtml).toContain('<body class="dt-page-body">');
      expect(await text(`${origin}/__diatomic/frame/page-home`)).toContain(
        '<body class="dt-page-body dt-page-alone">',
      );
      // Per-frame viewport and light/dark controls live in the component panel, plus Diatomic's own dark interface toggle.
      expect(after).toContain("data-device=mobile");
      expect(after).toContain("data-mode=dark");
      expect(after).toContain(".frame.app[data-mode=dark]");
      expect(after).toContain('data-action="ui-theme"');
      expect(after).toContain("html[data-ui=dark]");
      const entry = await text(`${origin}/@diatomic/entry/page-home?shell`);
      expect(entry).toContain("/src/app/layout.tsx");
      expect(entry).toContain('"router":"next-app"');
    } finally {
      await preview.close();
    }
  });

  it("tracks per-frame viewport presets via setDevice and currentDevice", async () => {
    const { DEVICES, setDevice, currentDevice } = await import("./frame-core.js");
    setDevice(DEVICES.mobile, "mobile");
    expect(currentDevice()).toBe("mobile");
    setDevice(DEVICES.tablet, "tablet");
    expect(currentDevice()).toBe("tablet");
    setDevice(DEVICES.desktop, "desktop");
    expect(currentDevice()).toBe("desktop");
  });

  it("switches light and dark classes, attributes, and color-scheme in both directions", async () => {
    const { applyThemeMode } = await import("./frame-core.js");
    const makeEl = (initialClasses: string[] = [], initialAttrs: Record<string, string> = {}) => {
      const classes = new Set(initialClasses);
      const attrs = new Map(Object.entries(initialAttrs));
      return {
        style: { colorScheme: "" },
        classList: {
          contains: (c: string) => classes.has(c),
          add: (c: string) => {
            classes.add(c);
          },
          remove: (c: string) => {
            classes.delete(c);
          },
        },
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => {
          attrs.set(name, value);
        },
      };
    };

    // App started stuck in dark mode (e.g. next-themes / Tailwind / DaisyUI / Bootstrap).
    const root = makeEl(["dark"], {
      "data-theme": "dark",
      "data-mode": "dark",
      "data-color-scheme": "dark",
      "data-bs-theme": "dark",
    });
    root.style.colorScheme = "dark";
    const body = makeEl(["dark"], { "data-theme": "dark" });

    // Switching to light clears .dark and updates all theme attributes and color-scheme.
    expect(applyThemeMode("light", root, body)).toBe(true);
    expect(root.style.colorScheme).toBe("light");
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.classList.contains("light")).toBe(true);
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(root.getAttribute("data-mode")).toBe("light");
    expect(root.getAttribute("data-color-scheme")).toBe("light");
    expect(root.getAttribute("data-bs-theme")).toBe("light");
    expect(body.classList.contains("dark")).toBe(false);
    expect(body.classList.contains("light")).toBe(true);
    expect(body.getAttribute("data-theme")).toBe("light");

    // Re-applying the same mode is a no-op (prevents MutationObserver loops).
    expect(applyThemeMode("light", root, body)).toBe(false);

    // Switching to dark flips everything back.
    expect(applyThemeMode("dark", root, body)).toBe(true);
    expect(root.style.colorScheme).toBe("dark");
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.classList.contains("light")).toBe(false);
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(root.getAttribute("data-mode")).toBe("dark");
    expect(root.getAttribute("data-color-scheme")).toBe("dark");
    expect(root.getAttribute("data-bs-theme")).toBe("dark");
    expect(body.classList.contains("dark")).toBe(true);
    expect(body.getAttribute("data-theme")).toBe("dark");
    expect(applyThemeMode("dark", root, body)).toBe(false);

    // Custom named themes (e.g. data-theme="corporate") are preserved.
    const namedRoot = makeEl([], { "data-theme": "corporate" });
    applyThemeMode("dark", namedRoot);
    expect(namedRoot.getAttribute("data-theme")).toBe("corporate");
    expect(namedRoot.classList.contains("dark")).toBe(true);
    expect(namedRoot.getAttribute("data-color-scheme")).toBe("dark");
  });

  it("detects overlays and supplies interactive close/open-change callbacks", async () => {
    const { detectOverlay, overlayCallbacks } = await import("./frame-core.js");
    expect(detectOverlay("ConfirmModal", {})).toEqual({ openProp: "open", initialOpen: true });
    expect(detectOverlay("Panel", { isOpen: false })).toEqual({
      openProp: "isOpen",
      initialOpen: false,
    });
    expect(detectOverlay("Button", { label: "Save" })).toBeUndefined();

    let state = true;
    const customClose = () => {};
    const wired = overlayCallbacks(
      (v) => {
        state = v;
      },
      { onClose: customClose, title: "Hello" },
    );
    expect(wired.onClose).toBe(customClose);
    expect(wired.title).toBe("Hello");
    (wired.onDismiss as () => void)();
    expect(state).toBe(false);
    (wired.onOpenChange as (v: boolean) => void)(true);
    expect(state).toBe(true);
  });
});
