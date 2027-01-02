/**
 * The live side of a project: Vite serving its frames, and an index of what to render, kept up
 * to date as files change. Vite updates the frames themselves in place (hot reload); the index
 * only changes when components, their variants, stories or the global CSS change.
 */

import { realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { normalizePath } from "vite";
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
  /** Slugs of the frames opened so far that use any of these files, directly or not. */
  dependents(files: readonly string[]): Promise<string[]>;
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
    async dependents(files) {
      const { vite } = await server;
      const graph = vite.environments.client.moduleGraph;
      const seen = new Set(
        files.flatMap((f) => [
          ...(graph.getModulesByFile(normalizePath(join(project, f))) ?? []),
          ...(realProject !== project
            ? (graph.getModulesByFile(normalizePath(join(realProject, f))) ?? [])
            : []),
        ]),
      );
      // A Set grows while it's walked, so this follows importers all the way up to the frames.
      for (const module of seen) for (const importer of module.importers) seen.add(importer);
      const slugs = [...seen].flatMap(
        (m) => /\/@diatomic\/entry\/([a-z0-9-]+)/.exec(m.url)?.[1] ?? [],
      );
      return [...new Set(slugs)];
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
  const realProject = (() => {
    try {
      return realpathSync(project);
    } catch {
      return project;
    }
  })();
  void server.then(
    (s) => {
      s.vite.watcher.on("all", (_event, file) => {
        const realFile = (() => {
          try {
            return realpathSync(file);
          } catch {
            return file;
          }
        })();
        const rawRel = relative(project, file);
        const rel = (rawRel.startsWith("..") ? relative(realProject, realFile) : rawRel)
          .split(sep)
          .join("/");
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
