import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildError, bundleComponent, findComponent } from "./bundle.js";
import { frameDocument } from "./frame-document.js";

const require = createRequire(import.meta.url);
const packageDir = (name: string) => dirname(require.resolve(`${name}/package.json`));

async function project(files: Record<string, string>, dependency: string): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "diatomic-bundle-")));
  const all = {
    "package.json": JSON.stringify({ dependencies: { [dependency]: "*" } }),
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  await mkdir(join(root, "node_modules"), { recursive: true });
  await symlink(packageDir(dependency), join(root, "node_modules", dependency));
  return root;
}

const PREACT = {
  "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
  "src/index.css": ":root { --brand: #2563eb }\n.button { background: url(./dot.svg) }",
  "src/dot.svg": '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>',
  "src/components/button.tsx": `const cva = (_a: string, _b: unknown) => (_p: unknown) => "button";
const buttonVariants = cva("", { variants: { variant: { solid: "", ghost: "" } } });
export function Button(p: { children?: unknown }) { return <button class={buttonVariants({})}>real-button-source{p.children}</button> }`,
  "src/components/card.tsx":
    "export function Card() { return <div>card</div> }\nexport function CardTitle() { return <h3>title</h3> }",
  "src/components/broken.tsx":
    'import { nope } from "not-installed";\nexport function Broken() { return <div>{nope}</div> }',
  "secret.env": "TOKEN=hunter2",
};

describe("bundleComponent", () => {
  it("builds a component into one script and stylesheet that load nothing", async () => {
    const root = await project(PREACT, "preact");
    const before = process.env.NODE_ENV;
    const bundle = await bundleComponent({ project: root, component: "Button" });
    expect(bundle).toMatchObject({
      slug: "button",
      file: "src/components/button.tsx",
      framework: "preact",
      props: { variant: ["solid", "ghost"] },
    });
    expect(bundle.js).toContain("real-button-source");
    expect(bundle.js).not.toMatch(/\bimport\s*\(|^\s*import\b/m);
    expect(bundle.css).toContain("--brand");
    expect(bundle.css).toContain("data:image/svg+xml");
    // Vite sets it while it builds; the live preview in the same process mustn't notice.
    expect(process.env.NODE_ENV).toBe(before);
  });

  it("renders a usage in the component's place", async () => {
    const root = await project(PREACT, "preact");
    const bundle = await bundleComponent({
      project: root,
      component: "src/components/card.tsx",
      usage:
        'import { Card } from "@/components/card";\nexport default () => <section>composed-here<Card /></section>',
    });
    expect(bundle.js).toContain("composed-here");
    expect(bundle.js).toContain("card");
  });

  it("only lets a usage import code from packages and the project", async () => {
    const root = await project(PREACT, "preact");
    const show = (from: string) =>
      bundleComponent({
        project: root,
        component: "Card",
        usage: `import x from ${JSON.stringify(from)};\nexport default () => <p>{x}</p>`,
      });
    await expect(show("/secret.env?raw")).rejects.toThrow(/no query suffixes/);
    const outside = join(await mkdtemp(join(tmpdir(), "diatomic-outside-")), "x.ts");
    await writeFile(outside, "export default 'outside'", "utf8");
    await expect(show(outside)).rejects.toThrow(/outside this project/);
  });

  it("says what's wrong when it can't", async () => {
    const root = await project(PREACT, "preact");
    await expect(bundleComponent({ project: root, component: "Broken" })).rejects.toThrow(
      /broken\.tsx imports "not-installed", which isn't installed/,
    );
    await expect(bundleComponent({ project: root, component: "Buton" })).rejects.toThrow(
      /No component "Buton".*Button \(src\/components\/button\.tsx\)/,
    );
    const empty = await mkdtemp(join(tmpdir(), "diatomic-empty-"));
    await expect(bundleComponent({ project: empty, component: "Button" })).rejects.toThrow(empty);
  });

  it("builds Vue components, and takes no TSX usage for them", async () => {
    const root = await project(
      {
        "src/components/BaseButton.vue":
          '<script setup lang="ts">\ndefineProps<{ variant?: "solid" | "ghost" }>();\n</script>\n<template><button>vue-button<slot /></button></template>\n<style scoped>button { color: red }</style>',
      },
      "vue",
    );
    const bundle = await bundleComponent({ project: root, component: "BaseButton" });
    expect(bundle.framework).toBe("vue");
    expect(bundle.js).toContain("vue-button");
    await expect(
      bundleComponent({ project: root, component: "BaseButton", usage: "export default 1" }),
    ).rejects.toThrow(/component_examples_save/);
  });
});

describe("findComponent", () => {
  const base = { props: {}, parts: [] as string[], framework: "react" as const };
  const list = [
    { ...base, slug: "card", name: "Card", file: "src/ui/card.tsx", parts: ["CardTitle"] },
    { ...base, slug: "alert-dialog", name: "AlertDialog", file: "src/ui/alert-dialog.tsx" },
    { ...base, slug: "page-home", name: "/", file: "app/page.tsx", route: "/" },
  ];
  it("takes a file, name, part, slug or route", () => {
    for (const [wanted, slug] of [
      ["./src/ui/card.tsx", "card"],
      ["card", "card"],
      ["CardTitle", "card"],
      ["alert-dialog", "alert-dialog"],
      ["alertdialog", "alert-dialog"],
      ["/", "page-home"],
    ] as const)
      expect(findComponent(list, wanted)?.slug, wanted).toBe(slug);
    expect(findComponent(list, "Tabs")).toBeUndefined();
  });
});

describe("buildError", () => {
  it("drops the stack trace and the project's path", () => {
    expect(buildError("Bad CSS in /app/src/a.css\n    at run (/x/y.js:1:2)", "/app")).toBe(
      "Bad CSS in src/a.css",
    );
  });
});

describe("frameDocument", () => {
  const bundle = {
    slug: "x",
    name: "X",
    file: "x.tsx",
    framework: "react" as const,
    props: {},
    js: 'a="</script><!--"',
    css: 'b{content:"</style>"}',
  };
  it("keeps the bundle inside its own elements and blocks the network", () => {
    const html = frameDocument(bundle);
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(html.match(/<\/style>/g)).toHaveLength(1);
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("connect-src");
  });
});
