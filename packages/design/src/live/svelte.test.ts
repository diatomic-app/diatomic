import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanContext } from "../context.js";
import { scanProject } from "../infer.js";
import { startPreview } from "../preview.js";
import { initWorkspace } from "../workspace.js";
import { indexLive } from "./build.js";

// The real Svelte (a dev dependency): its compiler is what the Svelte plugin runs.
const SVELTE = dirname(createRequire(import.meta.url).resolve("svelte/package.json"));

async function kitProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-svelte-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ devDependencies: { "@sveltejs/kit": "2", svelte: "5" } }),
    "src/app.css": ":root { --brand: #2bd67b }",
    "src/lib/Button.svelte": `<script lang="ts">
  import { page } from "$app/stores";
  let { variant = "solid", children }: { variant?: "solid" | "ghost"; children?: any } = $props();
</script>
<button class={variant}>{@render children?.()} {$page.url.pathname}</button>`,
    "src/routes/+page.svelte":
      '<script>import Button from "$lib/Button.svelte";</script><Button>Hi</Button>',
    "src/routes/(app)/settings/+page.svelte": "<p>Settings</p>",
    "src/routes/+layout.svelte": "<slot />",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  await mkdir(join(root, "node_modules"), { recursive: true });
  await symlink(SVELTE, join(root, "node_modules", "svelte"));
  return root;
}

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

describe("Svelte and SvelteKit", () => {
  it("says Svelte 4 isn't supported, instead of breaking every frame", async () => {
    const root = await mkdtemp(join(tmpdir(), "diatomic-svelte4-"));
    await mkdir(join(root, "node_modules/svelte"), { recursive: true });
    await writeFile(
      join(root, "node_modules/svelte/package.json"),
      JSON.stringify({ name: "svelte", version: "4.2.19" }),
    );
    await writeFile(join(root, "Badge.svelte"), "<span><slot /></span>");
    const build = await indexLive(await scanProject(root));
    expect(build.components[0]?.error).toBe(
      "The preview needs Svelte 5 or newer; this project has Svelte 4.",
    );
  });

  it("indexes Svelte 5 components with their props, and SvelteKit pages", async () => {
    const root = await kitProject();
    const context = await scanContext(root);
    expect(context.frameworks).toEqual(["svelte"]);
    expect(context.pages.map((p) => [p.route, p.router])).toEqual([
      ["/", "sveltekit"],
      ["/settings", "sveltekit"],
    ]);
    const build = await indexLive(await scanProject(root), { pages: context.pages });
    expect(build.components.find((c) => c.name === "Button")).toMatchObject({
      framework: "svelte",
      props: { variant: ["solid", "ghost"] },
    });
    expect(build.components.filter((c) => c.route).map((c) => c.route)).toEqual(["/", "/settings"]);
  });

  it("compiles Svelte components in their frames, with SvelteKit's modules stubbed", async () => {
    const root = await kitProject();
    await initWorkspace(join(root, "diatomic"));
    const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
    try {
      const page = await fetchText(preview.url);
      const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(page.body)?.[1];
      const slug = /data-slug="(button-app)"/.exec(page.body)?.[1];
      const entry = await fetchText(`${origin}/@diatomic/entry/${slug}`);
      expect(entry.body).toContain("mountSvelte");
      expect(entry.body).toContain("/src/lib/Button.svelte");
      const component = await fetchText(`${origin}/src/lib/Button.svelte`);
      expect(component.status).toBe(200);
      expect(component.body).toContain("diatomic-stub");
      const home = await fetchText(`${origin}/src/routes/+page.svelte`);
      expect(home.status).toBe(200);
      const why = await fetchText(
        `${origin}/__diatomic/error?url=${encodeURIComponent("/src/routes/+page.svelte")}`,
      );
      expect(why.body).toBe("");
    } finally {
      await preview.close();
    }
  });

  it("initializes Svelte 5.61+ DOM operations using the browser condition without invalid_bundler_config", async () => {
    const { cp, readFile } = await import("node:fs/promises");
    const root = await mkdtemp(join(tmpdir(), "diatomic-svelte561-"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ devDependencies: { svelte: "5.61.0" } }),
      "utf8",
    );
    await mkdir(join(root, "src/lib/components"), { recursive: true });
    await writeFile(
      join(root, "src/lib/components/Auth.svelte"),
      "<button>Sign in</button>",
      "utf8",
    );
    // Copy the installed Svelte package and overlay Svelte 5.61+'s conditional init-operations export.
    const svelteDir = join(root, "node_modules/svelte");
    await mkdir(join(root, "node_modules"), { recursive: true });
    await cp(SVELTE, svelteDir, { recursive: true });
    const pkgPath = join(svelteDir, "package.json");
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
      version: string;
      exports: Record<string, unknown>;
      sideEffects?: string[];
    };
    pkg.version = "5.61.0";
    pkg.sideEffects = [
      ...(Array.isArray(pkg.sideEffects) ? pkg.sideEffects : []),
      "./src/internal/init-operations.js",
      "./src/internal/disclose-version.js",
    ];
    pkg.exports["./internal/init-operations"] = {
      "svelte-custom-renderer": "./src/internal/init-operations.js",
      browser: "./src/internal/init-operations.js",
      default: "./src/internal/server/init-operations.js",
    };
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
    await writeFile(
      join(svelteDir, "src/internal/init-operations.js"),
      'import { init_operations } from "./client/dom/operations.js";\nglobalThis.__diatomic_svelte_init_ops = true;\ninit_operations();\n',
      "utf8",
    );
    await mkdir(join(svelteDir, "src/internal/server"), { recursive: true });
    await writeFile(
      join(svelteDir, "src/internal/server/init-operations.js"),
      "// Server no-op: must NOT be selected in browser preview frames.\n",
      "utf8",
    );

    await initWorkspace(join(root, "diatomic"));
    const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
    try {
      const page = await fetchText(preview.url);
      const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(page.body)?.[1];
      expect(origin).toBeTruthy();
      const entry = await fetchText(`${origin}/@diatomic/entry/auth`);
      expect(entry.status).toBe(200);
      // Both side-effect-only imports must be preserved in the frame entry module.
      expect(entry.body).toMatch(/init-operations/);
      expect(entry.body).toMatch(/disclose-version/);
      // Fetch the pre-bundled init-operations chunk and confirm it resolved to the browser
      // implementation (running init_operations), NOT the empty server no-op.
      const initMatch = /import\s+["']([^"']*init-operations[^"']*)["']/.exec(entry.body);
      expect(initMatch?.[1]).toBeTruthy();
      const initChunk = await fetchText(`${origin}${initMatch?.[1]}`);
      expect(initChunk.status).toBe(200);
      expect(initChunk.body).toContain("__diatomic_svelte_init_ops");
      expect(initChunk.body).toContain("init_operations");
    } finally {
      await preview.close();
    }
  }, 20_000);
});
