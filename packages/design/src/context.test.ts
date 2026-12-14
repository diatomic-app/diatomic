import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeContext, pageOf, scanContext } from "./context.js";

describe("pageOf", () => {
  it("reads Next app and pages routes and routes/ folders", () => {
    expect(pageOf("app/page.tsx")?.route).toBe("/");
    expect(pageOf("src/app/(marketing)/pricing/page.tsx")?.route).toBe("/pricing");
    expect(pageOf("app/settings/[id]/@modal/page.tsx")?.route).toBe("/settings/[id]");
    expect(pageOf("pages/index.tsx")?.route).toBe("/");
    expect(pageOf("pages/blog/[slug].tsx")?.route).toBe("/blog/[slug]");
    expect(pageOf("pages/_app.tsx")).toBeUndefined();
    expect(pageOf("pages/api/hello.ts")).toBeUndefined();
    expect(pageOf("app/routes/_index.tsx")?.route).toBe("/");
    expect(pageOf("app/routes/users.$id.tsx")?.route).toBe("/users/[id]");
    expect(pageOf("src/routes/__root.tsx")).toBeUndefined();
    expect(pageOf("src/components/button.tsx")).toBeUndefined();
  });

  it("reads TanStack Router file routes", () => {
    expect(pageOf("src/routes/(auth)/sign-in.tsx")?.route).toBe("/sign-in");
    expect(pageOf("src/routes/_authenticated/settings/index.tsx")?.route).toBe("/settings");
    expect(pageOf("src/routes/posts.lazy.tsx")?.route).toBe("/posts");
    expect(pageOf("src/routes/-components/table.tsx")).toBeUndefined();
  });
});

describe("scanContext", () => {
  it("finds pages and docs, README first, and skips changelogs and dependencies", async () => {
    const root = await mkdtemp(join(tmpdir(), "diatomic-context-"));
    const files: Record<string, string> = {
      "README.md": "# Acme app\n\nThe customer dashboard.",
      "CHANGELOG.md": "# Changelog",
      "docs/design/forms.md": "---\nlayout: doc\n---\n# Forms\n\nLabels go above inputs.",
      "src/components/button.mdx": "# Button usage",
      "node_modules/pkg/README.md": "# Not ours",
      "src/app/page.tsx": "export default function Home() { return null }",
      "src/app/settings/page.tsx": "export default function Settings() { return null }",
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const context = await scanContext(root);
    expect(context.pages.map((p) => p.route)).toEqual(["/", "/settings"]);
    expect(context.docs.map((d) => d.file)).toEqual([
      "README.md",
      "docs/design/forms.md",
      "src/components/button.mdx",
    ]);
    expect(context.docs[1]).toMatchObject({
      title: "Forms",
      excerpt: "# Forms Labels go above inputs.",
    });
    const text = describeContext(context);
    expect(text).toContain("/settings  src/app/settings/page.tsx");
    expect(text).toContain("README.md: Acme app");
  });
});

describe("scanContext routes", () => {
  it("keeps a routes/ folder's index over its route.tsx layout", async () => {
    const root = await mkdtemp(join(tmpdir(), "diatomic-context-"));
    for (const f of ["src/routes/_app/route.tsx", "src/routes/_app/index.tsx"]) {
      await mkdir(join(root, f, ".."), { recursive: true });
      await writeFile(join(root, f), "export const Route = {}", "utf8");
    }
    const { pages } = await scanContext(root);
    expect(pages.map((p) => p.file)).toEqual(["src/routes/_app/index.tsx"]);
  });
});
