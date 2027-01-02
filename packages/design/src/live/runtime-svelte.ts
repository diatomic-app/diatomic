/**
 * Runs in the frame for one of the project's Svelte 5 components, with the project's Svelte:
 * mounts the component once per variant (or per Storybook story), catches errors per example,
 * and reports to the canvas (frame-core).
 */

import {
  dataHint,
  detectOverlay,
  type FrameExample,
  MAX_VALUES,
  overlayCallbacks,
  previewFailed,
  providerHint,
  type ShellModule,
  shellFallback,
  startReporting,
  VOID_NAME,
} from "./frame-core.js";

// biome-ignore lint/suspicious/noExplicitAny: Svelte comes from the project, untyped here.
type AnySvelte = any;

export interface SvelteMountConfig {
  module?: Record<string, unknown>;
  name?: string;
  props?: Record<string, string[]>;
  stories?: Record<string, unknown>;
  label: string;
  page?: boolean;
  /** Saved example data: rendered instead of the guessed variants (or the page's props). */
  examples?: FrameExample[];
  /** The app's root +layout.svelte to render the page in. */
  shell?: ShellModule;
  /** The project's frame wrapper, if any. */
  preview?: { default?: unknown; __failed?: string };
}

interface Example {
  title: string;
  component: unknown;
  props: Record<string, unknown>;
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountSvelte(Svelte: AnySvelte, config: SvelteMountConfig): void {
  const root = document.getElementById("root") as HTMLElement;
  const errors: string[] = [];
  const notes: string[] = [];
  if (config.preview?.__failed) notes.push(previewFailed(config.preview.__failed));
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
      const msg = (error as Error).message;
      target.replaceChildren(el("pre", "dt-error", String(error)));
      errors.push(`${title}: ${msg}`);
      const hint = providerHint(msg, Boolean(config.preview)) ?? dataHint(msg);
      if (hint && !notes.includes(hint)) notes.push(hint);
    }
  };

  if (config.page) {
    const page = el("div", "dt-page");
    root.replaceChildren(page);
    const Page = config.module?.default;
    const first = config.examples?.[0];
    const props = {
      data: {},
      form: null,
      params: first?.route?.params ?? {},
      ...(first?.props ?? {}),
    };
    const Layout = config.shell && !config.shell.__failed ? config.shell.default : undefined;
    if (config.shell?.__failed) notes.push(shellFallback(config.shell.__failed));
    if (!Page) page.append(el("pre", "dt-error", "This page has no default export"));
    else if (Layout) {
      // The layout renders the page where it renders {@render children()}.
      const children = Svelte.createRawSnippet(() => ({
        render: () => "<div></div>",
        setup: (node: HTMLElement) => {
          render(node, config.label, Page, props);
        },
      }));
      try {
        Svelte.mount(Layout, { target: page, props: { ...props, children } });
      } catch (error) {
        page.replaceChildren();
        notes.push(shellFallback((error as Error).message));
        render(page, config.label, Page, props);
      }
    } else render(page, config.label, Page, props);
    startReporting(root, errors, notes);
    return;
  }

  const examples: Example[] = [];
  let problem = "";
  const exampleComponent = config.module?.[config.name ?? ""] ?? config.module?.default;
  const withOverlayProps = (raw: Record<string, unknown>): Record<string, unknown> => {
    const overlay = detectOverlay(config.name ?? "", raw);
    if (!overlay) return raw;
    return {
      ...overlayCallbacks(() => {}, raw),
      [overlay.openProp]: overlay.initialOpen,
    };
  };

  if (config.examples?.length && exampleComponent) {
    for (const ex of config.examples)
      examples.push({
        title: ex.name,
        component: exampleComponent,
        props: {
          children: text(ex.children ?? config.label),
          ...withOverlayProps(ex.props ?? {}),
        },
      });
  } else if (config.stories) {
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
    const component = config.module?.[config.name ?? ""] ?? config.module?.default;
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
            props: withOverlayProps(p),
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
  startReporting(root, errors, notes);
}
