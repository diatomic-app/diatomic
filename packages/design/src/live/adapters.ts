/**
 * How each framework renders in a live frame: the Vite plugins that compile its components and
 * the entry module that mounts one. The framework-neutral part of a frame is frame-core.ts.
 */

import type { Plugin } from "vite";
import type { Framework } from "../frameworks.js";

export interface EntryContext {
  /** URL of a Diatomic module that runs in the frame, e.g. "runtime" or "frame-core". */
  module(name: string): string;
  /** URL of the component's file, or its stories file. */
  target: string;
  /** Whether `target` is a Storybook stories file. */
  stories: boolean;
  /** What the mount code needs: export name, variant props, label, page. */
  config: Record<string, unknown>;
  /** URL of the project's global stylesheet, if it has one. */
  css?: string;
}

export interface LiveAdapter {
  /** Vite plugins that compile this framework's components. */
  plugins(): Promise<Plugin[]>;
  /** Packages to pre-bundle, so CommonJS packages load as ES modules in the browser. */
  optimize: readonly string[];
  /** The frame's entry module. */
  entry(ctx: EntryContext): string;
}

const j = JSON.stringify;

/** Load the target and mount it, or show why it can't load. Shared by every adapter. */
function loadAndMount(ctx: EntryContext, mount: string): string {
  const key = ctx.stories ? "stories" : "module";
  return [
    ctx.css ? `import ${j(ctx.css)};` : "",
    `import { failed } from ${j(ctx.module("frame-core"))};`,
    `import(${j(ctx.target)}).then(`,
    `  (target) => ${mount}({ ...${j(ctx.config)}, ${key}: target }),`,
    `  (error) => failed(error, ${j(ctx.target)}),`,
    ");",
  ].join("\n");
}

export const LIVE_ADAPTERS: Partial<Record<Framework, LiveAdapter>> = {
  react: {
    async plugins() {
      const { default: react } = await import("@vitejs/plugin-react");
      return react();
    },
    optimize: ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"],
    entry(ctx) {
      return [
        'import * as React from "react";',
        'import * as ReactDOM from "react-dom/client";',
        `import { mount } from ${j(ctx.module("runtime"))};`,
        loadAndMount(ctx, "((config) => mount(React, ReactDOM, config))"),
      ].join("\n");
    },
  },
};
