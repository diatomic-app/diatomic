/**
 * Keeps a live build of the project's components up to date: builds once, then rebuilds when
 * the project's source changes, and says so, so the preview can reload.
 */

import { type FSWatcher, watch } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { scanContext } from "../context.js";
import { scanProject } from "../infer.js";
import { buildLive, type LiveBuild } from "./build.js";

export interface LiveProject {
  /** The latest build; waits for the first one. */
  current(): Promise<LiveBuild>;
  rebuild(): Promise<LiveBuild>;
  close(): void;
}

const IGNORED =
  /(^|[/\\])(node_modules|\.git|dist|build|out|\.next|\.nuxt|\.svelte-kit|\.turbo|\.vercel|\.cache|coverage|diatomic)([/\\]|$)/;
const SOURCE = /\.(tsx?|jsx?|mjs|cjs|css|scss|sass|less|pcss|vue|svelte|json|svg)$/;

/**
 * Folders to watch: every top-level folder that holds a component or the CSS, watched
 * recursively, plus the project folder itself without recursion (for config files). Watching
 * the whole project would walk node_modules.
 */
async function watchTargets(project: string, build: LiveBuild): Promise<string[]> {
  const tops = new Set<string>();
  const files = [
    ...build.components.flatMap((c) => [c.file, ...(c.stories ? [c.stories] : [])]),
    ...(build.cssEntry ? [build.cssEntry] : []),
  ];
  for (const f of files) {
    const top = f.split("/")[0];
    if (top && f.includes("/")) tops.add(top);
  }
  // A src/ folder is worth watching even before it has components in it.
  for (const entry of await readdir(project, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && /^(src|app|components|lib|styles|pages)$/.test(entry.name))
      tops.add(entry.name);
  }
  return [...tops].map((t) => join(project, t));
}

export function liveProject(
  project: string,
  options: {
    taken?: () => Promise<Set<string>>;
    /** After each build, with the project files (relative paths) whose change caused it. */
    onBuild?: (build: LiveBuild, changed: string[]) => void;
  } = {},
): LiveProject {
  let latest: Promise<LiveBuild> | undefined;
  let watchers: FSWatcher[] = [];
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  let changed = new Set<string>();

  const run = async (): Promise<LiveBuild> => {
    const [scan, context] = await Promise.all([scanProject(project), scanContext(project)]);
    const taken = (await options.taken?.()) ?? new Set<string>();
    return buildLive(scan, { taken, pages: context.pages });
  };

  const rewatch = async (build: LiveBuild) => {
    if (closed || watchers.length > 0) return;
    const onChange = (dir: string) => (_event: string, file: string | Buffer | null) => {
      const name = file ? join(dir, file.toString()) : dir;
      const rel = relative(project, name).split(sep).join("/");
      if (IGNORED.test(rel) || (file && !SOURCE.test(rel))) return;
      changed.add(rel);
      clearTimeout(timer);
      timer = setTimeout(() => void self.rebuild(), 120);
    };
    for (const dir of await watchTargets(project, build)) {
      try {
        watchers.push(watch(dir, { recursive: true }, onChange(dir)));
      } catch {
        // Folder gone or not watchable: skip it.
      }
    }
    try {
      watchers.push(watch(project, { recursive: false }, onChange(project)));
    } catch {
      // Same.
    }
  };

  const self: LiveProject = {
    current() {
      latest ??= self.rebuild();
      return latest;
    },
    rebuild() {
      const next = run();
      const files = [...changed];
      changed = new Set();
      latest = next;
      void next.then(
        (build) => {
          if (latest === next) options.onBuild?.(build, files);
          return rewatch(build);
        },
        () => {},
      );
      return next;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      for (const w of watchers) w.close();
      watchers = [];
    },
  };
  return self;
}
