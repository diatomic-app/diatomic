/**
 * The live side of a project: Vite serving its frames, and an index of what to render, kept up
 * to date as files change. Vite updates the frames themselves in place (hot reload); the index
 * only changes when components, their variants, stories or the global CSS change.
 */

import { relative, sep } from "node:path";
import { scanContext } from "../context.js";
import type { ExampleSet } from "../examples.js";
import { scanProject } from "../infer.js";
import { indexLive, type LiveBuild } from "./build.js";
import { type LiveServer, startLiveServer } from "./server.js";

export interface LiveProject {
  /** The latest index; waits for the first one. */
  current(): Promise<LiveBuild>;
  rebuild(): Promise<LiveBuild>;
  /** Where the frames are served, e.g. "http://127.0.0.1:53211". */
  origin(): Promise<string>;
  close(): Promise<void>;
}

const SOURCE = /\.(tsx?|jsx?|mjs|cjs|css|scss|sass|less|pcss|vue|svelte|json|svg)$/;

export function liveProject(
  project: string,
  options: {
    host?: string;
    taken?: () => Promise<Set<string>>;
    /** Saved example data for the project's components (diatomic/examples/). */
    examples?: () => Promise<ExampleSet[]>;
    /** After each index, with the project files (relative paths) whose change caused it. */
    onBuild?: (build: LiveBuild, changed: string[]) => void;
  } = {},
): LiveProject {
  let latest: Promise<LiveBuild> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let changed = new Set<string>();
  let closed = false;

  const run = async (): Promise<LiveBuild> => {
    const [scan, context] = await Promise.all([scanProject(project), scanContext(project)]);
    const taken = (await options.taken?.()) ?? new Set<string>();
    const examples = (await options.examples?.()) ?? [];
    return indexLive(scan, { taken, pages: context.pages, examples });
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
          if (latest === next && !closed) options.onBuild?.(build, files);
        },
        () => {},
      );
      return next;
    },
    async origin() {
      return (await server).origin;
    },
    async close() {
      closed = true;
      clearTimeout(timer);
      await (await server.catch(() => undefined))?.close();
    },
  };

  const server: Promise<LiveServer> = startLiveServer({
    project,
    host: options.host ?? "127.0.0.1",
    index: () => self.current(),
  });
  void server.then(
    (s) => {
      s.vite.watcher.on("all", (_event, file) => {
        const rel = relative(project, file).split(sep).join("/");
        if (closed || rel.startsWith("..") || !SOURCE.test(rel)) return;
        changed.add(rel);
        clearTimeout(timer);
        timer = setTimeout(() => void self.rebuild(), 120);
      });
    },
    () => {},
  );
  return self;
}
