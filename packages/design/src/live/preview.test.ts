import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { previewFile } from "./build.js";
import { keepPlugin, projectViteExtras } from "./project-config.js";
import { providerHint, wrapInPreview } from "./runtime.js";

// Just enough of React to see what wraps what.
const React = {
  createElement: (type: unknown, props: unknown, ...children: unknown[]) => {
    if (typeof type === "function" && !(type as { isWrapper?: boolean }).isWrapper)
      return (type as (p: unknown) => unknown)({ ...(props as object), children: children[0] });
    return { type: (type as { name?: string }).name ?? type, children };
  },
};

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-preview-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

describe("frame wrapper", () => {
  it("prefers diatomic/preview over Storybook's", async () => {
    const both = await project({ "diatomic/preview.tsx": "", ".storybook/preview.ts": "" });
    expect(previewFile(both)).toBe("diatomic/preview.tsx");
    const storybook = await project({ ".storybook/preview.jsx": "" });
    expect(previewFile(storybook)).toBe(".storybook/preview.jsx");
    expect(previewFile(await project({}))).toBeUndefined();
  });

  it("applies decorators innermost first, then the default export around them", () => {
    function Wrapper() {}
    Wrapper.isWrapper = true;
    const decorators = [
      (Story: () => unknown) => ({ type: "Theme", children: [Story()] }),
      (Story: () => unknown) => ({ type: "Router", children: [Story()] }),
    ];
    const render = wrapInPreview(React, () => "content", { default: Wrapper, decorators }, {});
    expect(render()).toEqual({
      type: "Wrapper",
      children: [{ type: "Router", children: [{ type: "Theme", children: ["content"] }] }],
    });
  });

  it("renders bare when there's no wrapper or it failed to load", () => {
    expect(wrapInPreview(React, () => "content", undefined, {})()).toBe("content");
    expect(wrapInPreview(React, () => "content", { __failed: "boom" }, {})()).toBe("content");
  });

  it("points at the wrapper when a component needs a provider", () => {
    expect(providerHint("useTheme must be used inside ThemeProvider", false)).toMatch(
      /diatomic\/preview\.tsx/,
    );
    expect(providerHint("No QueryClient set, use QueryClientProvider to set one", true)).toMatch(
      /doesn't add yet/,
    );
    expect(providerHint("Cannot read properties of null (reading 'isServer')", false)).toBeTruthy();
    expect(
      providerHint(
        "Cannot destructure property 'history' of 'useRouter(...)' as it is null.",
        true,
      ),
    ).toBeTruthy();
    expect(providerHint("useTasks has to be used within <TasksContext>", true)).toBeTruthy();
    expect(providerHint("x is not a function", false)).toBeUndefined();
    expect(providerHint("Cannot read properties of undefined (reading 'username')", false)).toBe(
      undefined,
    );
  });
});

describe("project vite config", () => {
  it("keeps CSS and asset plugins, not framework ones", () => {
    expect(keepPlugin("@tailwindcss/vite:generate:serve")).toBe(true);
    expect(keepPlugin("vite-plugin-svgr")).toBe(true);
    expect(keepPlugin("vite:react-babel")).toBe(false);
    expect(keepPlugin("vite-plugin-sveltekit-compile")).toBe(false);
  });

  it("reads aliases and plugins, and never throws", async () => {
    const root = await project({
      "vite.config.mjs": `export default { resolve: { alias: { "~": "/src" } }, define: { __X__: "1" }, plugins: [{ name: "@tailwindcss/vite:scan" }, [{ name: "vite:react-babel" }]] }`,
    });
    const extras = await projectViteExtras(root);
    expect(extras.aliases).toEqual([{ find: "~", replacement: "/src" }]);
    expect(extras.plugins.map((p) => p.name)).toEqual(["@tailwindcss/vite:scan"]);
    expect(extras.skipped).toEqual(["vite:react-babel"]);
    expect(extras.define).toEqual({ __X__: "1" });
    const broken = await project({ "vite.config.mjs": "throw new Error('no')" });
    const brokenExtras = await projectViteExtras(broken);
    expect(brokenExtras.plugins).toEqual([]);
    expect(brokenExtras.error).toContain("no");
  });
});
