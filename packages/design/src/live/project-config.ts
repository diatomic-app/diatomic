/**
 * The parts of a project's own vite.config that frames need. The whole config is for the app
 * (SvelteKit, Nuxt, Remix and the like take over the server), so it isn't used as is. Frames
 * take only the plugins that change how source and CSS compile, such as Tailwind's, and the
 * project's import aliases.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Alias, loadConfigFromFile, type Plugin, type PluginOption } from "vite";

const CONFIG_FILES = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cts",
  "vite.config.cjs",
];

/**
 * Plugins frames can use, by name prefix: they compile CSS or assets and don't need the app.
 * Framework plugins are left out: the preview brings its own, for one framework per frame.
 */
const KEPT_PLUGINS = [
  "@tailwindcss/vite",
  "vite-plugin-svgr",
  "vite:svgr",
  "vanilla-extract",
  "vite-tsconfig-paths",
  "unplugin-icons",
  "vite-plugin-pages-svg",
  "unocss",
  "vite-plugin-windicss",
  "@linaria",
  "styled-jsx",
  "vite-plugin-glsl",
  "vite-plugin-string",
  "vite:mdx",
  "@mdx-js/rollup",
];

export interface ProjectViteExtras {
  plugins: Plugin[];
  aliases: Alias[];
  /** The project's `define` values, such as import.meta.env replacements. */
  define: Record<string, unknown>;
  /** Plugin names that were left out, for diatomic doctor. */
  skipped: string[];
  /** Error message when vite.config failed to load, if any. */
  error?: string;
}

export function keepPlugin(name: string): boolean {
  return KEPT_PLUGINS.some((p) => name.startsWith(p));
}

async function flatten(options: PluginOption[] | undefined): Promise<Plugin[]> {
  const out: Plugin[] = [];
  for (const option of options ?? []) {
    const value = await option;
    if (!value) continue;
    if (Array.isArray(value)) out.push(...(await flatten(value)));
    else if (typeof value === "object" && "name" in value) out.push(value as Plugin);
  }
  return out;
}

function toAliases(alias: unknown): Alias[] {
  if (!alias) return [];
  if (Array.isArray(alias)) return alias as Alias[];
  return Object.entries(alias as Record<string, string>).map(([find, replacement]) => ({
    find,
    replacement,
  }));
}

/** Read the project's vite.config, if it has one. Never throws: no config means no extras. */
export async function projectViteExtras(project: string): Promise<ProjectViteExtras> {
  const empty: ProjectViteExtras = { plugins: [], aliases: [], define: {}, skipped: [] };
  const file = CONFIG_FILES.find((f) => existsSync(join(project, f)));
  if (!file) return empty;
  try {
    const loaded = await loadConfigFromFile(
      { command: "serve", mode: "development" },
      join(project, file),
      project,
      "silent",
    );
    const config = loaded?.config;
    if (!config) return empty;
    const all = await flatten(config.plugins);
    return {
      plugins: all.filter((p) => keepPlugin(p.name)),
      aliases: toAliases(config.resolve?.alias),
      define: (config.define ?? {}) as Record<string, unknown>,
      skipped: all.filter((p) => !keepPlugin(p.name)).map((p) => p.name),
    };
  } catch (error) {
    return {
      ...empty,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
