/**
 * How each framework renders in a live frame: the Vite plugins that compile its components and
 * the entry module that mounts one. The framework-neutral part of a frame is frame-core.ts.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Alias, Plugin } from "vite";
import type { Framework } from "../frameworks.js";

/** What adapters know about the project. */
export interface ProjectInfo {
  root: string;
  /** Dependency names in the project's package.json. */
  deps: Set<string>;
}

export interface EntryContext {
  project: ProjectInfo;
  /** URL of a Diatomic module that runs in the frame, e.g. "runtime" or "frame-core". */
  module(name: string): string;
  /** URL of the component's file, or its stories file. */
  target: string;
  /** Whether `target` is a Storybook stories file. */
  stories: boolean;
  /** What the mount code needs: export name, variant props, label, page. */
  config: Record<string, unknown>;
  /** URLs of the project's global stylesheets, in order. */
  css: string[];
  /** URL of the app layout to render a page in, when the frame asks for it. */
  shell?: string;
  /** URL of the project's frame wrapper (its providers), when it has one. */
  preview?: string;
  /** Where the stubbed routers say the frame is (the first example's route). */
  route?: Record<string, unknown>;
}

export interface LiveAdapter {
  /** Its Vite plugin needs the framework installed, at a supported version, to load. */
  needsFramework?: boolean;
  /** A JSX framework: only the project's one JSX framework loads its plugin. */
  jsx?: boolean;
  /** Vite plugins that compile this framework's components. */
  plugins(): Promise<Plugin[]>;
  /** Packages that must resolve to one copy for the whole frame. */
  dedupe?: string[];
  /** Import aliases the framework's app would set up (Nuxt's "~"). */
  aliases?(project: ProjectInfo): Alias[];
  /** Packages to pre-bundle, so CommonJS packages load as ES modules in the browser. */
  optimize: readonly string[];
  /** Extra project-dependent packages/subpaths to pre-bundle (e.g. Svelte 5.61+ init-operations). */
  optimizeFor?(project: ProjectInfo): string[];
  /** The frame's entry module. */
  entry(ctx: EntryContext): string;
}

const j = JSON.stringify;

/** Read the target project's own svelte/package.json exports map (for Svelte 5.61+ subpaths). */
function svelteExports(projectRoot: string): Record<string, unknown> {
  try {
    const pkgPath = createRequire(join(projectRoot, "package.json")).resolve("svelte/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { exports?: Record<string, unknown> };
    return pkg.exports ?? {};
  } catch {
    return {};
  }
}

/** Load the target and mount it, or show why it can't load. Shared by every adapter. */
function loadAndMount(ctx: EntryContext, mount: string): string {
  const key = ctx.stories ? "stories" : "module";
  // A layout that doesn't load isn't fatal: the page shows alone, with a note.
  const shell = ctx.shell
    ? `import(${j(ctx.shell)}).catch((e) => ({ __failed: String((e && e.message) || e) }))`
    : "Promise.resolve(undefined)";
  // The wrapper loads before the target, so its providers and global CSS are in place.
  const preview = ctx.preview
    ? `import(${j(ctx.preview)}).catch((e) => ({ __failed: String((e && e.message) || e) }))`
    : "Promise.resolve(undefined)";
  const css = ctx.css.length
    ? `Promise.allSettled([${ctx.css.map((url) => `import(${j(url)})`).join(", ")}])`
    : "Promise.resolve()";
  return [
    `import { failed } from ${j(ctx.module("frame-core"))};`,
    // Before the component loads: the stubbed routers read it.
    `globalThis.__diatomicRoute = ${j(ctx.route ?? {})};`,
    `${css}.then(() => ${preview}).then((preview) => Promise.all([import(${j(ctx.target)}), ${shell}, preview])).then(`,
    `  ([target, shell, preview]) => ${mount}({ ...${j(ctx.config)}, ${key}: target, ...(shell ? { shell } : {}), ...(preview ? { preview } : {}) }),`,
    `  (error) => failed(error, ${j(ctx.target)}),`,
    ");",
  ].join("\n");
}

/** Nuxt's names a component may use without importing them; set as globals in Nuxt frames. */
export const NUXT_GLOBALS = [
  "ref",
  "reactive",
  "computed",
  "watch",
  "watchEffect",
  "readonly",
  "shallowRef",
  "toRef",
  "toRefs",
  "unref",
  "isRef",
  "nextTick",
  "onMounted",
  "onBeforeMount",
  "onUnmounted",
  "onBeforeUnmount",
  "onUpdated",
  "provide",
  "inject",
  "useSlots",
  "useAttrs",
  "markRaw",
  "useTemplateRef",
  "useId",
  "useRoute",
  "useRouter",
  "navigateTo",
  "useHead",
  "useSeoMeta",
  "definePageMeta",
  "useState",
  "useRuntimeConfig",
  "useNuxtApp",
  "useFetch",
  "useAsyncData",
  "useLazyFetch",
  "useLazyAsyncData",
  "useCookie",
  "$fetch",
] as const;

export const LIVE_ADAPTERS: Partial<Record<Framework, LiveAdapter>> = {
  react: {
    jsx: true,
    async plugins() {
      const { default: react } = await import("@vitejs/plugin-react");
      return react();
    },
    optimize: ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"],
    dedupe: ["react", "react-dom"],
    entry(ctx) {
      return [
        'import * as React from "react";',
        'import * as ReactDOM from "react-dom/client";',
        `import { mount } from ${j(ctx.module("runtime"))};`,
        loadAndMount(ctx, "((config) => mount(React, ReactDOM, config))"),
      ].join("\n");
    },
  },
  vue: {
    needsFramework: true,
    async plugins() {
      const { default: vue } = await import("@vitejs/plugin-vue");
      return [vue()];
    },
    optimize: ["vue", "vue-router"],
    aliases(project) {
      // The full build compiles story templates at runtime.
      const aliases: Alias[] = [];
      try {
        const full = createRequire(join(project.root, "package.json")).resolve(
          "vue/dist/vue.esm-bundler.js",
        );
        aliases.push({ find: /^vue$/, replacement: full });
      } catch {
        // An unusual Vue install: keep its default build.
      }
      if (project.deps.has("nuxt")) {
        // Nuxt 4 keeps the app in app/; earlier versions at the root.
        const src = existsSync(join(project.root, "app"))
          ? join(project.root, "app")
          : project.root;
        aliases.push(
          { find: /^(~~|@@)\//, replacement: `${project.root}/` },
          { find: /^(~|@)\//, replacement: `${src}/` },
        );
      }
      return aliases;
    },
    entry(ctx) {
      const nuxt = ctx.project.deps.has("nuxt");
      // A plain Vue app with vue-router: each frame gets an in-memory router at "/".
      const router = !nuxt && ctx.project.deps.has("vue-router");
      return [
        'import * as Vue from "vue";',
        router ? 'import * as VueRouter from "vue-router";' : "const VueRouter = undefined;",
        `import { mountVue } from ${j(ctx.module("runtime-vue"))};`,
        nuxt
          ? [
              'import * as nuxtImports from "#imports";',
              `for (const name of ${j(NUXT_GLOBALS)}) globalThis[name] ??= nuxtImports[name];`,
              'const components = import.meta.glob(["/components/**/*.vue", "/app/components/**/*.vue"]);',
            ].join("\n")
          : "const components = {};",
        loadAndMount(
          ctx,
          `((config) => mountVue(Vue, { ...config, components, nuxt: ${nuxt}, router: VueRouter }))`,
        ),
      ].join("\n");
    },
  },
  svelte: {
    needsFramework: true,
    async plugins() {
      const { svelte, vitePreprocess } = await import("@sveltejs/vite-plugin-svelte");
      // The project's svelte.config.js is for SvelteKit's whole app (adapters): not loaded.
      return svelte({ configFile: false, preprocess: vitePreprocess() });
    },
    dedupe: ["svelte"],
    // The Svelte plugin sets up Svelte's own pre-bundling, but reads Diatomic's installed
    // svelte/package.json rather than the project's. Include Svelte 5.61+ side-effect subpaths
    // from the project's own Svelte so they share the pre-bundled operations.js module state.
    optimize: [],
    optimizeFor(project) {
      const exportsMap = svelteExports(project.root);
      return ["svelte/internal/init-operations", "svelte/internal/disclose-version"].filter(
        (sub) => `./${sub.slice("svelte/".length)}` in exportsMap,
      );
    },
    aliases(project) {
      return project.deps.has("@sveltejs/kit")
        ? [{ find: /^\$lib/, replacement: join(project.root, "src", "lib") }]
        : [];
    },
    entry(ctx) {
      const exportsMap = svelteExports(ctx.project.root);
      const sideEffects: string[] = [];
      // Svelte 5.61+ initializes DOM getters via svelte/internal/init-operations; importing it
      // explicitly ensures init_operations() runs before mount() even when compiled with an
      // older Svelte 5.x compiler.
      if ("./internal/init-operations" in exportsMap) {
        sideEffects.push('import "svelte/internal/init-operations";');
      }
      if ("./internal/disclose-version" in exportsMap) {
        sideEffects.push('import "svelte/internal/disclose-version";');
      }
      return [
        ...sideEffects,
        'import * as Svelte from "svelte";',
        `import { mountSvelte } from ${j(ctx.module("runtime-svelte"))};`,
        loadAndMount(ctx, "((config) => mountSvelte(Svelte, config))"),
      ].join("\n");
    },
  },
  solid: {
    jsx: true,
    needsFramework: true,
    async plugins() {
      const { default: solid } = await import("vite-plugin-solid");
      return [solid()];
    },
    // The Solid plugin sets up Solid's own pre-bundling.
    optimize: [],
    entry(ctx) {
      return [
        'import * as Solid from "solid-js";',
        'import { render } from "solid-js/web";',
        `import { mountSolid } from ${j(ctx.module("runtime-solid"))};`,
        loadAndMount(ctx, "((config) => mountSolid(Solid, render, config))"),
      ].join("\n");
    },
  },
  preact: {
    jsx: true,
    needsFramework: true,
    async plugins() {
      const { default: preact } = await import("@preact/preset-vite");
      return preact({ prerender: { enabled: false }, devToolsEnabled: false });
    },
    optimize: [],
    entry(ctx) {
      // Preact's React compatibility runs the React frame runtime as is.
      return [
        'import * as React from "preact/compat";',
        'import * as ReactDOM from "preact/compat/client";',
        `import { mount } from ${j(ctx.module("runtime"))};`,
        loadAndMount(ctx, "((config) => mount(React, ReactDOM, config))"),
      ].join("\n");
    },
  },
};
