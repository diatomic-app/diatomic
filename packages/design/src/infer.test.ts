import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeScan, parseColor, parseLength, scanProject } from "./infer.js";
import { resolveTheme } from "./theme.js";
import { importProject, loadWorkspace, saveComponent, setupWorkspace } from "./workspace.js";

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-infer-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

const SHADCN = {
  "src/app/globals.css": `@theme {
  --color-brand-50: oklch(0.97 0.02 250);
  --spacing: 0.25rem;
  --text-base: 1rem;
  --text-lg: 1.125rem;
  --radius-md: 0.5rem;
  --font-sans: "Inter", system-ui, sans-serif;
}
:root { --primary: 222.2 47.4% 11.2%; --primary-foreground: 210 40% 98%; }`,
  "src/components/ui/button.tsx": `const buttonVariants = cva("inline-flex", {
  variants: {
    variant: { default: "a", destructive: "b", outline: "c", ghost: "d", link: "e" },
    size: { default: "h-9", sm: "h-8", lg: "h-10", icon: "size-9" },
  },
});
function Button(props: Props) { return null }
export { Button, buttonVariants };`,
  "src/components/ui/badge.tsx": `export interface BadgeProps { tone?: "neutral" | "danger"; size?: "sm" | "md" }
export function Badge(p: BadgeProps) { return null }`,
  "src/components/ui/dialog.tsx": "export const Dialog = () => null",
  "src/components/ui/button.stories.tsx": "export const Primary = {}",
  "src/components/TextInput.vue": `<script setup lang="ts">defineProps<{ size?: "small" | "large" }>()</script>`,
  "node_modules/lib/Button.tsx": "export const IgnoredButton = () => null",
};

describe("parseColor and parseLength", () => {
  it("reads the color formats projects use", () => {
    expect(parseColor("#ABC")).toBe("#aabbcc");
    expect(parseColor("#5b5bd6ff")).toBe("#5b5bd6");
    expect(parseColor("rgb(91, 91, 214)")).toBe("#5b5bd6");
    expect(parseColor("hsl(0 100% 50%)")).toBe("#ff0000");
    expect(parseColor("0 100% 50%")).toBe("#ff0000");
    expect(parseColor("oklch(0.628 0.2577 29.23)")).toBe("#ff0000");
    expect(parseColor("var(--x)")).toBeUndefined();
    expect(parseLength("0.25rem")).toBe(4);
    expect(parseLength("12px")).toBe(12);
    expect(parseLength("calc(1px)")).toBeUndefined();
  });
});

describe("scanProject", () => {
  it("infers the theme and components of a shadcn/Tailwind project", async () => {
    const scan = await scanProject(await project(SHADCN));
    expect(scan.theme).toEqual({
      seed: "#0f172a",
      spacingBase: 4,
      typeBase: 16,
      typeRatio: 1.125,
      radius: 8,
      fontFamily: "'Inter', system-ui, sans-serif",
    });
    expect(scan.themeSources.seed).toBe("--primary in src/app/globals.css");
    const names = scan.components.map((c) => c.name).sort();
    expect(names).toEqual(["Badge", "Button", "Dialog", "TextInput"]);
    const button = scan.components.find((c) => c.name === "Button");
    expect(button?.props.variant).toEqual(["default", "destructive", "outline", "ghost", "link"]);
    expect(button?.spec?.variants).toEqual({
      intent: ["primary", "secondary", "danger", "neutral"],
      size: ["sm", "md", "lg"],
    });
    expect(scan.components.find((c) => c.name === "TextInput")?.spec?.variants?.size).toEqual([
      "sm",
      "lg",
    ]);
    expect(scan.components.find((c) => c.name === "Dialog")?.spec).toBeUndefined();
    expect(describeScan(scan)).toContain("Other components (no preview kind yet): Dialog");
  });

  it("reads Tailwind config colors, SCSS variables and DTCG tokens", async () => {
    const scan = await scanProject(
      await project({
        "tailwind.config.ts": `export default { theme: { extend: { colors: { brand: { 50: "#eef", 600: "#2563eb" } } } } }`,
        "styles/_vars.scss": "$space-unit: 8px;\n$radius: 6px;",
        "tokens/base.tokens.json": JSON.stringify({
          font: { size: { base: { $type: "dimension", $value: { value: 15, unit: "px" } } } },
        }),
      }),
    );
    expect(scan.theme).toMatchObject({ seed: "#2563eb", spacingBase: 8, radius: 6, typeBase: 15 });
  });

  it("gives each component in a file only its own variants", async () => {
    const scan = await scanProject(
      await project({
        "src/ui/sidebar.tsx": `const sidebarMenuButtonVariants = cva("", {
  variants: { variant: { default: "", outline: "" }, size: { sm: "", lg: "" } },
});
export interface SidebarProps { variant?: "sidebar" | "floating" | "inset" }
export function Sidebar(p: SidebarProps) { return null }
export function SidebarInput() { return null }
export function SidebarMenuButton() { return <b className={sidebarMenuButtonVariants({})} /> }`,
      }),
    );
    const props = Object.fromEntries(scan.components.map((c) => [c.name, c.props]));
    expect(props.Sidebar).toEqual({ variant: ["sidebar", "floating", "inset"] });
    expect(props.SidebarInput).toEqual({});
    expect(props.SidebarMenuButton).toEqual({
      variant: ["default", "outline"],
      size: ["sm", "lg"],
    });
  });

  it("returns nothing for an empty folder", async () => {
    const scan = await scanProject(await project({ "README.md": "hi" }));
    expect(scan.theme).toEqual({});
    expect(scan.components).toEqual([]);
  });
});

describe("importing into the workspace", () => {
  it("creates the workspace from the project, and starters when nothing is found", async () => {
    const root = await project(SHADCN);
    const setup = await setupWorkspace(root, join(root, "diatomic"));
    expect(setup.created).toBe(true);
    expect(setup.imported?.saved).toHaveLength(3);
    const ws = await loadWorkspace(join(root, "diatomic"));
    expect(ws.theme.seed).toBe("#0f172a");
    expect(ws.components.map((c) => c.spec?.source?.file)).toContain(
      "src/components/ui/button.tsx",
    );
    expect((await setupWorkspace(root, join(root, "diatomic"))).created).toBe(false);

    const empty = await project({});
    const starter = await setupWorkspace(empty, join(empty, "diatomic"));
    expect(starter.imported).toBeUndefined();
    expect((await loadWorkspace(join(empty, "diatomic"))).components.length).toBeGreaterThan(0);
  });

  it("keeps hand-written specs unless asked to overwrite", async () => {
    const root = await project(SHADCN);
    const ws = join(root, "diatomic");
    await saveComponent(ws, { name: "Button", kind: "button", label: "Mine" });
    const first = await importProject(root, ws);
    expect(first.kept).toEqual(["Button"]);
    const file = join(ws, "components", "button.json");
    expect(JSON.parse(await readFile(file, "utf8")).label).toBe("Mine");
    const second = await importProject(root, ws, { overwrite: true });
    expect(second.kept).toEqual([]);
    expect(JSON.parse(await readFile(file, "utf8")).source.component).toBe("Button");
  });
});

describe("resolveTheme fontFamily", () => {
  it("refuses markup and normalizes quotes", () => {
    expect(resolveTheme({ fontFamily: '"Inter", sans-serif' }).fontFamily).toBe(
      "'Inter', sans-serif",
    );
    expect(() => resolveTheme({ fontFamily: "x</style><script>" })).toThrow(/fontFamily/);
  });
});
