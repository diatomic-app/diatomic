import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { changeSource, declarationsOf, describeEdits, fileMatcher } from "./change.js";

let root: string;
const put = async (file: string, text: string) => {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), text);
};
const get = (file: string) => readFile(join(root, file), "utf8");

const CSS = `/* --radius: 1px; isn't it */
:root { --radius: 0.5rem; --shadow: 0 1px 2px rgb(0 0 0 / 0.1); }
.dark, [data-theme="dark"] {
  --radius: 0.25rem;
  --bg: url("data:image/svg+xml;{}")
}
@theme inline { --radius-lg: var(--radius); }
`;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "diatomic-change-"));
  await put("src/globals.css", CSS);
  await put("src/ui/button.tsx", 'a("rounded-md p-2");\r\nb("rounded-md");\r\n');
  await put("src/ui/card.tsx", 'c("rounded-md $1");\n');
  await put("README.md", "rounded-md is our radius\n");
  await put("node_modules/x/index.js", "rounded-md");
  await put(".env", "A=rounded-md");
});

describe("changeSource", () => {
  it("sets a CSS variable where scope says", async () => {
    const edits = await changeSource(root, [
      { token: "--radius", value: "0.75rem", scope: ":root" },
      { token: "--radius", value: "1rem", scope: ".dark" },
      { token: "--bg", value: "red" },
    ]);
    const css = await get("src/globals.css");
    expect(css).toContain(":root { --radius: 0.75rem; --shadow");
    expect(css).toContain("--radius: 1rem;\n  --bg: red\n}");
    expect(css).toContain("--radius: 1px; isn't it");
    expect(css).toContain("--radius-lg: var(--radius)");
    expect(edits).toHaveLength(3);
  });

  it("names the places when a variable is set in several, and writes nothing", async () => {
    await expect(
      changeSource(root, [
        { find: "rounded-md", replace: "x" },
        { token: "--radius", value: "1rem" },
      ]),
    ).rejects.toThrow(/Change 2: --radius is set in more than one place.*:root: 0\.5rem.*\.dark/);
    expect(await get("src/ui/card.tsx")).toContain("rounded-md");
    expect(await get("src/globals.css")).toBe(CSS);
  });

  it("replaces text in code, and leaves docs, packages, hidden files and line ends alone", async () => {
    const edits = await changeSource(root, [{ find: "rounded-md", replace: "rounded-$1" }]);
    expect(await get("src/ui/button.tsx")).toBe('a("rounded-$1 p-2");\r\nb("rounded-$1");\r\n');
    expect(await get("README.md")).toContain("rounded-md");
    expect(await get("node_modules/x/index.js")).toBe("rounded-md");
    expect(await get(".env")).toBe("A=rounded-md");
    expect(describeEdits(edits)).toMatch(
      /^Changed 3 places in 2 files\.\nsrc\/ui\/button\.tsx:1\n- a/,
    );
  });

  it("takes a regex, files and a dry run", async () => {
    const change = { find: "rounded-(\\w+)", replace: "r-$1", regex: true, files: "src/**/c*.tsx" };
    const edits = await changeSource(root, [change], { dryRun: true });
    expect(edits).toEqual([
      expect.objectContaining({ file: "src/ui/card.tsx", after: 'c("r-md $1");' }),
    ]);
    expect(await get("src/ui/card.tsx")).toContain("rounded-md");
    await changeSource(root, [change]);
    expect(await get("src/ui/card.tsx")).toBe('c("r-md $1");\n');
    expect(await get("src/ui/button.tsx")).toContain("rounded-md");
  });

  it("asks for files when a change is very broad, and can't leave the project", async () => {
    await put("src/many.ts", "aa\n".repeat(150));
    await expect(changeSource(root, [{ find: "a", replace: "b" }])).rejects.toThrow(/Pass files/);
    await expect(changeSource(root, [{ find: "a", replace: "b", files: "../**" }])).rejects.toThrow(
      /no file matches/,
    );
  });

  it("finds variables in a Vue file's styles", () => {
    const [found] = declarationsOf(
      "<template>{{ x }}</template>\n<style scoped>\n:root { --a: 1px }\n</style>",
      "--a",
    );
    expect(found).toMatchObject({ scope: [":root"], value: "1px" });
  });
});

describe("fileMatcher", () => {
  it.each([
    ["src/ui", "src/ui/button.tsx", true],
    ["src/u", "src/ui/button.tsx", false],
    ["*.css", "src/globals.css", true],
    ["src/*.tsx", "src/ui/button.tsx", false],
    ["**/*.{tsx,vue}", "a.vue", true],
    ["./src/**", "src/ui/button.tsx", true],
  ])("%s, %s: %s", (pattern, file, yes) => {
    expect(fileMatcher(pattern)(file)).toBe(yes);
  });
});
