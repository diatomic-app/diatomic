/**
 * The frameworks Diatomic knows: which files belong to which, how a project's framework is
 * detected, and which ones the live preview renders. Each framework is one adapter, so adding a
 * framework is adding an entry here and its mount code.
 *
 * Detection reads package.json files only; it never runs project code.
 */

import { readFile } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";

export const FRAMEWORKS = ["react", "vue", "svelte", "solid", "preact"] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export interface FrameworkAdapter {
  name: Framework;
  /** Display name, e.g. "SvelteKit" is still "Svelte" here. */
  label: string;
  /** Dependencies in package.json that mean a project uses it. */
  packages: readonly string[];
  /** Component file extensions it owns. `.tsx` and `.jsx` are shared by the JSX frameworks. */
  extensions: readonly string[];
  /** The live preview renders its components from source. */
  live: boolean;
}

const JSX = [".tsx", ".jsx"] as const;

export const ADAPTERS: Record<Framework, FrameworkAdapter> = {
  react: {
    name: "react",
    label: "React",
    packages: ["react", "next"],
    extensions: JSX,
    live: true,
  },
  vue: { name: "vue", label: "Vue", packages: ["vue", "nuxt"], extensions: [".vue"], live: false },
  svelte: {
    name: "svelte",
    label: "Svelte",
    packages: ["svelte", "@sveltejs/kit"],
    extensions: [".svelte"],
    live: false,
  },
  solid: {
    name: "solid",
    label: "Solid",
    packages: ["solid-js", "@solidjs/start"],
    extensions: JSX,
    live: false,
  },
  preact: {
    name: "preact",
    label: "Preact",
    packages: ["preact"],
    extensions: JSX,
    live: false,
  },
};

/** Every extension some framework owns. */
export const COMPONENT_EXTENSIONS = new Set(Object.values(ADAPTERS).flatMap((a) => a.extensions));

type Deps = Set<string>;

function frameworksIn(deps: Deps): Framework[] {
  return FRAMEWORKS.filter((f) => ADAPTERS[f].packages.some((p) => deps.has(p)));
}

/**
 * Which JSX framework a `.tsx`/`.jsx` file uses, from the dependencies that cover it. Solid and
 * Preact projects often list `react` too (types, compat), so they win when present; Preact only
 * when it isn't next to React itself.
 */
function jsxFramework(deps: Deps): Framework {
  if (ADAPTERS.solid.packages.some((p) => deps.has(p))) return "solid";
  const react = ADAPTERS.react.packages.some((p) => deps.has(p));
  if (deps.has("preact") && !react) return "preact";
  return "react";
}

export interface FrameworkDetector {
  /** The framework a component file belongs to, or undefined when it isn't a component file. */
  forFile(path: string): Promise<Framework | undefined>;
  /** Frameworks found in the project's package.json files so far, in FRAMEWORKS order. */
  found(): Framework[];
}

/**
 * Detect frameworks per file, from the nearest package.json files between the file and the
 * project root (merged, so a monorepo package inherits the root's dependencies).
 */
export function frameworkDetector(root: string): FrameworkDetector {
  const own = new Map<string, Promise<Deps>>();
  const merged = new Map<string, Promise<Deps>>();
  const seen = new Set<Framework>();

  const depsOf = (dir: string): Promise<Deps> => {
    let hit = own.get(dir);
    if (!hit) {
      hit = readFile(join(dir, "package.json"), "utf8").then(
        (text) => {
          const pkg = JSON.parse(text) as Record<string, unknown>;
          const deps: Deps = new Set();
          for (const key of ["dependencies", "devDependencies", "peerDependencies"]) {
            const group = pkg[key];
            if (group && typeof group === "object")
              for (const name of Object.keys(group)) deps.add(name);
          }
          for (const f of frameworksIn(deps)) seen.add(f);
          return deps;
        },
        () => new Set<string>(),
      );
      own.set(dir, hit);
    }
    return hit;
  };

  /** The dependencies of `dir` and every folder above it up to the root. */
  const depsUpTo = (dir: string): Promise<Deps> => {
    let hit = merged.get(dir);
    if (!hit) {
      const inside = relative(root, dir);
      const parent = !inside || inside.split(sep)[0] === ".." ? undefined : dirname(dir);
      hit = Promise.all([
        depsOf(dir),
        parent ? depsUpTo(parent) : Promise.resolve(new Set<string>()),
      ]).then(([mine, above]) => new Set([...above, ...mine]));
      merged.set(dir, hit);
    }
    return hit;
  };

  return {
    async forFile(path) {
      const ext = extname(path).toLowerCase();
      if (ext === ".vue") return "vue";
      if (ext === ".svelte") return "svelte";
      if (!(JSX as readonly string[]).includes(ext)) return undefined;
      return jsxFramework(await depsUpTo(dirname(path)));
    },
    found: () => FRAMEWORKS.filter((f) => seen.has(f)),
  };
}

/** The frameworks a project's root package.json names. */
export async function detectFrameworks(root: string): Promise<Framework[]> {
  const detector = frameworkDetector(root);
  await detector.forFile(join(root, "index.tsx"));
  return detector.found();
}
