/**
 * Runs in the frame for one of the project's Svelte 5 components, with the project's Svelte:
 * mounts the component once per variant (or per Storybook story), catches errors per example,
 * and reports to the canvas (frame-core).
 */

import { startReporting } from "./frame-core.js";

// biome-ignore lint/suspicious/noExplicitAny: Svelte comes from the project, untyped here.
type AnySvelte = any;

export interface SvelteMountConfig {
  module?: Record<string, unknown>;
  name?: string;
  props?: Record<string, string[]>;
  stories?: Record<string, unknown>;
  label: string;
  page?: boolean;
}

interface Example {
  title: string;
  component: unknown;
  props: Record<string, unknown>;
}

const MAX_VALUES = 8;
const VOID_NAME =
  /(input|textarea|switch|checkbox|radio|slider|separator|progress|avatar|image|img|icon|spinner|skeleton)$/i;

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountSvelte(Svelte: AnySvelte, config: SvelteMountConfig): void {
  const root = document.getElementById("root") as HTMLElement;
  const errors: string[] = [];
  const text = (value: string) =>
    Svelte.createRawSnippet(() => ({
      render: () => `<span>${value.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</span>`,
    }));
  window.addEventListener("error", (e) => errors.push(e.message));
  window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));

  const render = (target: HTMLElement, title: string, component: unknown, props: object) => {
    try {
      Svelte.mount(component, { target, props });
    } catch (error) {
      target.replaceChildren(el("pre", "dt-error", String(error)));
      errors.push(`${title}: ${(error as Error).message}`);
    }
  };

  if (config.page) {
    const page = el("div", "dt-page");
    root.replaceChildren(page);
    const Page = config.module?.default;
    if (Page) render(page, config.label, Page, { data: {}, form: null, params: {} });
    else page.append(el("pre", "dt-error", "This page has no default export"));
    startReporting(root, errors);
    return;
  }

  const examples: Example[] = [];
  let problem = "";
  if (config.stories) {
    const meta = (config.stories.default ?? {}) as AnySvelte;
    for (const [key, value] of Object.entries(config.stories)) {
      if (key === "default" || key === "__namedExportsOrder") continue;
      const story = (value ?? {}) as AnySvelte;
      const args = { ...(meta.args ?? {}), ...(story.args ?? {}) };
      const custom = typeof story.render === "function" ? story.render(args) : undefined;
      const component = custom?.Component ?? meta.component;
      if (!component) continue;
      examples.push({
        title: story.name ?? key.replace(/([a-z])([A-Z])/g, "$1 $2"),
        component,
        props: { children: text(config.label), ...args, ...(custom?.props ?? {}) },
      });
    }
  } else {
    const component = config.module?.default;
    if (!component) problem = `${config.name} has no default export`;
    else {
      const keys = Object.keys(config.props ?? {});
      const sizeKey = keys.find((k) => /^sizes?$/.test(k));
      const mainKey = keys.find((k) => k !== sizeKey);
      const mains = mainKey ? (config.props?.[mainKey] ?? []).slice(0, MAX_VALUES) : [undefined];
      const sizes = sizeKey ? (config.props?.[sizeKey] ?? []).slice(0, MAX_VALUES) : [undefined];
      const bare = VOID_NAME.test(config.name ?? "");
      for (const size of sizes)
        for (const main of mains) {
          const p: Record<string, unknown> = bare
            ? { "aria-label": config.label, placeholder: config.label }
            : { children: text(config.label) };
          if (mainKey && main !== undefined) p[mainKey] = main;
          if (sizeKey && size !== undefined) p[sizeKey] = size;
          examples.push({
            title: [main, size].filter((v) => v !== undefined).join(" · ") || (config.name ?? ""),
            component,
            props: p,
          });
        }
    }
  }

  const grid = el("div", "dt-grid");
  root.replaceChildren(grid);
  if (problem) grid.append(el("pre", "dt-error", problem));
  for (const ex of examples) {
    const figure = el("figure", "dt-example");
    const slot = el("div", "dt-slot");
    figure.append(slot, el("figcaption", "", ex.title));
    grid.append(figure);
    render(slot, ex.title, ex.component, ex.props);
  }
  startReporting(root, errors);
}
