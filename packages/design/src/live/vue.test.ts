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
import { nuxtName } from "./runtime-vue.js";

// The real Vue (a dev dependency): its compiler is what the Vue plugin runs.
const VUE = dirname(createRequire(import.meta.url).resolve("vue/package.json"));

async function nuxtProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-vue-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ dependencies: { nuxt: "3.17.0", vue: "3.5.17" } }),
    "assets/main.css": ":root { --brand: #2bd67b }",
    "components/base/BaseButton.vue": `<script setup lang="ts">
defineProps<{ variant?: "solid" | "ghost"; size?: "sm" | "md" }>();
const count = ref(0);
</script>
<template><button :class="variant" @click="count++"><slot /></button></template>`,
    "pages/index.vue":
      '<template><main><BaseButton>Hi</BaseButton><NuxtLink to="/a">A</NuxtLink></main></template>',
    "pages/users/[id].vue": "<template><p>User</p></template>",
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  await mkdir(join(root, "node_modules"), { recursive: true });
  await symlink(VUE, join(root, "node_modules", "vue"));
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

describe("Vue and Nuxt", () => {
  it("gives plain Vue apps with vue-router an in-memory router, and Nuxt apps none", async () => {
    const root = await mkdtemp(join(tmpdir(), "diatomic-vue-router-"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { vue: "3", "vue-router": "4" } }),
    );
    await mkdir(join(root, "src/components"), { recursive: true });
    await writeFile(
      join(root, "src/components/BackButton.vue"),
      '<script setup>import { useRoute } from "vue-router"; const route = useRoute();</script><template><a>{{ route.path }}</a></template>',
    );
    await mkdir(join(root, "node_modules"), { recursive: true });
    await symlink(VUE, join(root, "node_modules", "vue"));
    await symlink(
      dirname(createRequire(import.meta.url).resolve("vue-router/package.json")),
      join(root, "node_modules", "vue-router"),
    );
    await initWorkspace(join(root, "diatomic"));
    const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
    try {
      const page = await fetchText(preview.url);
      const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(page.body)?.[1];
      const entry = await fetchText(`${origin}/@diatomic/entry/backbutton`);
      expect(entry.status).toBe(200);
      expect(entry.body).toMatch(/vue-router/);
      expect(entry.body).toContain("router: VueRouter");
    } finally {
      await preview.close();
    }
    const nuxt = await nuxtProject();
    await initWorkspace(join(nuxt, "diatomic"));
    const nuxtPreview = await startPreview({ root: join(nuxt, "diatomic"), port: 0 });
    try {
      const page = await fetchText(nuxtPreview.url);
      const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(page.body)?.[1];
      const entry = await fetchText(`${origin}/@diatomic/entry/basebutton`);
      expect(entry.body).toContain("const VueRouter = undefined");
    } finally {
      await nuxtPreview.close();
    }
  });

  it("names Nuxt's auto-imported components as Nuxt does", () => {
    expect(nuxtName("/components/base/BaseButton.vue")).toBe("BaseButton");
    expect(nuxtName("/components/base/Button.vue")).toBe("BaseButton");
    expect(nuxtName("/app/components/form/text-input/index.vue")).toBe("FormTextInput");
  });

  it("reads Options API and PropType variants", async () => {
    const root = await mkdtemp(join(tmpdir(), "diatomic-vue-props-"));
    await writeFile(
      join(root, "Tag.vue"),
      `<script>
import type { PropType } from "vue";
export default {
  props: {
    tone: { type: String, validator: (v) => ["info", "warn"].includes(v) },
    size: { type: String as PropType<"sm" | "lg">, default: "sm" },
  },
};
</script><template><span><slot /></span></template>`,
    );
    const [tag] = (await scanProject(root)).components;
    expect(tag?.props).toEqual({ tone: ["info", "warn"], size: ["sm", "lg"] });
  });

  it("indexes Vue components with their props, and Nuxt pages", async () => {
    const root = await nuxtProject();
    const scan = await scanProject(root);
    const context = await scanContext(root);
    expect(context.frameworks).toEqual(["vue"]);
    expect(context.pages.map((p) => [p.route, p.router])).toEqual([
      ["/", "nuxt"],
      ["/users/[id]", "nuxt"],
    ]);
    const build = await indexLive(scan, { pages: context.pages });
    const button = build.components.find((c) => c.name === "BaseButton");
    expect(button).toMatchObject({
      framework: "vue",
      props: { variant: ["solid", "ghost"], size: ["sm", "md"] },
    });
    expect(build.components.filter((c) => c.route).map((c) => c.route)).toEqual([
      "/",
      "/users/[id]",
    ]);
    expect(build.components.every((c) => !c.error)).toBe(true);
  });

  it("compiles Vue components in their frames, with Nuxt's auto-imports", async () => {
    const root = await nuxtProject();
    await initWorkspace(join(root, "diatomic"));
    const preview = await startPreview({ root: join(root, "diatomic"), port: 0 });
    try {
      const page = await fetchText(preview.url);
      const origin = /src="(http:\/\/127\.0\.0\.1:\d+)\/__diatomic\/frame\//.exec(page.body)?.[1];
      expect(origin).toBeDefined();
      const slug = /data-slug="(basebutton[\w-]*)"/.exec(page.body)?.[1];
      const entry = await fetchText(`${origin}/@diatomic/entry/${slug}`);
      expect(entry.status).toBe(200);
      expect(entry.body).toContain("mountVue");
      expect(entry.body).toContain("/components/base/BaseButton.vue");
      expect(entry.body).toContain("nuxtImports");
      const sfc = await fetchText(`${origin}/components/base/BaseButton.vue`);
      expect(sfc.status).toBe(200);
      expect(sfc.body).toContain("export default");
      const errors = await fetchText(
        `${origin}/__diatomic/error?url=${encodeURIComponent("/components/base/BaseButton.vue")}`,
      );
      expect(errors.body).toBe("");
    } finally {
      await preview.close();
    }
  });
});
