/**
 * Runs in the preview's frame for one of the project's own components, bundled with the
 * project's React. It renders the component in each of its variants (or the component's
 * Storybook stories, when it has some), catches errors per example, checks text contrast, and
 * tells the canvas its size and findings.
 *
 * It doesn't import React: the entry passes in the project's React, so the component and the
 * runtime share one copy. Reporting to the canvas is shared with every framework (frame-core).
 */

import { type Composition, compose } from "./compose.js";
import {
  type FrameExample,
  type ShellModule,
  shellFallback,
  startReporting,
} from "./frame-core.js";

// The few React shapes the runtime uses, kept loose so any React 17+ works.
// biome-ignore lint/suspicious/noExplicitAny: React comes from the project, untyped here.
type AnyReact = any;
// biome-ignore lint/suspicious/noExplicitAny: same.
type AnyComponent = any;

export interface MountConfig {
  /** The component file's exports. */
  module?: Record<string, unknown>;
  /** The export to render. */
  name?: string;
  /** Variant props found in the source, e.g. { variant: ["default", "outline"] }. */
  props?: Record<string, string[]>;
  /** A CSF stories file's exports, when the component has stories. */
  stories?: Record<string, unknown>;
  /** Shown as the example's text. */
  label: string;
  /** A page: render the default export once, whole, at desktop width. */
  page?: boolean;
  /** The app's layout to render the page in (Next.js app/layout or pages/_app). */
  shell?: ShellModule;
  /** Which router the page belongs to: pages/_app takes the page as `Component`. */
  router?: string;
  /** Saved example data: rendered instead of the guessed variants (or the page's props). */
  examples?: FrameExample[];
  /**
   * The project's frame wrapper: diatomic/preview.tsx or .storybook/preview.tsx. Its default
   * export (a component taking children) and its Storybook-style `decorators` wrap the frame,
   * so components that need the app's providers (theme, router, data) render on their own.
   */
  preview?: PreviewModule;
}

export interface PreviewModule {
  default?: unknown;
  decorators?: unknown;
  /** Set when the wrapper itself failed to load. */
  __failed?: string;
}

/** Storybook's decorator shape, loosely: (Story, context) => element. */
type Decorator = (story: AnyComponent, context: Record<string, unknown>) => unknown;

/**
 * Wrap a frame's content in the project's providers. Decorators apply as in Storybook: the
 * first in the list sits closest to the content. Then the default export wraps all of them.
 */
export function wrapInPreview(
  React: AnyReact,
  content: () => unknown,
  preview: PreviewModule | undefined,
  context: Record<string, unknown>,
): () => unknown {
  if (!preview || preview.__failed) return content;
  const decorators = Array.isArray(preview.decorators)
    ? (preview.decorators.filter((d) => typeof d === "function") as Decorator[])
    : typeof preview.decorators === "function"
      ? [preview.decorators as Decorator]
      : [];
  let render = content;
  for (const decorator of decorators) {
    const inner = render;
    const Story = () => inner();
    render = () => decorator(Story, { args: {}, globals: {}, parameters: {}, ...context });
  }
  const Wrapper = preview.default;
  if (typeof Wrapper === "function" || (Wrapper && typeof Wrapper === "object")) {
    const inner = render;
    render = () => React.createElement(Wrapper, null, inner());
  }
  // As a component, so decorators that use hooks follow React's rules.
  const Framed = () => render();
  return () => React.createElement(Framed);
}

/** Errors that mean a component needs one of the app's providers around it. */
const NEEDS_PROVIDER =
  /provider|(must|has to) be (used )?(inside|within)|of null \(reading '|\(\.\.\.\)' as it is null|outside (of )?(a|the)?\s*<?\w*(router|provider)|No QueryClient|in the context of a <Router>|useNavigate\(\) may be used only/i;

/** What to do when a component needs the app's providers. */
export function providerHint(message: string, hasPreview: boolean): string | undefined {
  if (!NEEDS_PROVIDER.test(message)) return undefined;
  return hasPreview
    ? "This component needs a provider that diatomic/preview.tsx doesn't add yet. Add it there."
    : "This component needs one of your app's providers. Add diatomic/preview.tsx that wraps children in them (theme, router, data), or ask your agent to write it.";
}

/** Why the wrapper didn't load, said as a note on every frame. */
export function previewFailed(reason: string): string {
  return `The frame wrapper didn't load (${reason}), so frames render without the app's providers.`;
}

interface Example {
  title: string;
  /** How much to pass the component: its parts, then plain text, then nothing. */
  render: (level: number) => unknown;
}
const PARTS = 2;

/** Elements with no size of their own: they take their container's width. */
const FILLS_WIDTH = /(separator|skeleton|progress|slider|aspectratio)$/i;

/** Errors from props that hold the app's data and weren't passed. */
const NEEDS_DATA =
  /of undefined \(reading|undefined or null to object|undefined is not (iterable|an object)|is not iterable/i;

/** What to do when a component needs data. */
export function dataHint(message: string): string | undefined {
  return NEEDS_DATA.test(message)
    ? "This component needs data in its props. Ask your agent to add an example for it (component_data, then component_examples_save)."
    : undefined;
}

/** Elements that can't take children: render them bare from the start. */
const VOID_NAME =
  /(input|textarea|switch|checkbox|radio|slider|separator|progress|avatar|image|img|icon|spinner|skeleton)$/i;
const MAX_VALUES = 8;

function examplesFromStories(
  React: AnyReact,
  stories: Record<string, unknown>,
  label: string,
): Example[] {
  const meta = (stories.default ?? {}) as {
    component?: AnyComponent;
    args?: Record<string, unknown>;
    render?: (args: Record<string, unknown>) => unknown;
  };
  const out: Example[] = [];
  for (const [key, value] of Object.entries(stories)) {
    if (key === "default" || key === "__namedExportsOrder") continue;
    const story =
      typeof value === "function"
        ? { render: value as (a: Record<string, unknown>) => unknown }
        : ((value ?? {}) as {
            name?: string;
            args?: Record<string, unknown>;
            render?: (a: Record<string, unknown>) => unknown;
          });
    const args = { ...(meta.args ?? {}), ...((story as { args?: object }).args ?? {}) };
    const render = (story as { render?: unknown }).render ?? meta.render;
    const title = (story as { name?: string }).name ?? key.replace(/([a-z])([A-Z])/g, "$1 $2");
    out.push({
      title,
      render: () =>
        typeof render === "function"
          ? (render as (a: Record<string, unknown>) => unknown)(args)
          : meta.component
            ? React.createElement(meta.component, args, (args.children as unknown) ?? label)
            : null,
    });
  }
  return out;
}

function examplesFromProps(
  React: AnyReact,
  component: AnyComponent,
  props: Record<string, string[]>,
  label: string,
  name: string,
  parts: Composition | undefined,
): Example[] {
  // The first variant-like prop across, sizes down: one example per pair.
  const keys = Object.keys(props);
  const sizeKey = keys.find((k) => /^sizes?$/.test(k));
  const mainKey = keys.find((k) => k !== sizeKey);
  const mains = mainKey ? (props[mainKey] ?? []).slice(0, MAX_VALUES) : [undefined];
  const sizes = sizeKey ? (props[sizeKey] ?? []).slice(0, MAX_VALUES) : [undefined];
  const out: Example[] = [];
  for (const size of sizes) {
    for (const main of mains) {
      const p: Record<string, unknown> = {};
      if (mainKey && main !== undefined) p[mainKey] = main;
      if (sizeKey && size !== undefined) p[sizeKey] = size;
      const title = [main, size].filter((v) => v !== undefined).join(" · ") || name;
      out.push({
        title,
        render: (level) =>
          level === PARTS && parts
            ? parts.wrap(
                React.createElement(component, { ...parts.props, ...p }, ...parts.children),
              )
            : level
              ? React.createElement(component, p, size && /icon/.test(size) ? "★" : label)
              : React.createElement(component, { "aria-label": label, placeholder: label, ...p }),
      });
    }
  }
  return out;
}

export function mount(React: AnyReact, ReactDOM: AnyReact, config: MountConfig): void {
  const root = document.getElementById("root") as HTMLElement;
  const errors: string[] = [];
  const notes: string[] = [];

  // One error boundary per example: a component that throws shows its error and nothing else
  // breaks. Each time it throws it gets one more try with less (inputs take no children).
  class Boundary extends React.Component {
    // biome-ignore lint/suspicious/noExplicitAny: React class component props.
    constructor(props: any) {
      super(props);
      this.state = { error: null, level: props.level };
    }
    static getDerivedStateFromError(error: Error) {
      return { error };
    }
    componentDidCatch(error: Error) {
      // biome-ignore lint/suspicious/noExplicitAny: React class component state.
      const self = this as any;
      if (self.state.level > 0) {
        self.setState({ error: null, level: self.state.level - 1 });
        if (self.props.shell) notes.push(shellFallback(error.message));
      } else {
        errors.push(`${self.props.title}: ${error.message}`);
        const hint =
          providerHint(error.message, Boolean(config.preview)) ?? dataHint(error.message);
        if (hint && !notes.includes(hint)) notes.push(hint);
      }
    }
    render() {
      // biome-ignore lint/suspicious/noExplicitAny: React class component.
      const self = this as any;
      if (self.state.error && self.state.level === 0)
        return React.createElement("pre", { className: "dt-error" }, String(self.state.error));
      // It threw: render nothing until componentDidCatch retries it with less.
      if (self.state.error) return null;
      return self.props.example.render(self.state.level);
    }
  }

  let examples: Example[] = [];
  let problem = "";
  if (config.page) {
    // A default export, or a TanStack Router file route's component.
    const route = config.module?.Route as
      | { options?: { component?: unknown }; component?: unknown }
      | undefined;
    const Page = config.module?.default ?? route?.options?.component ?? route?.component;
    const pageProps = config.examples?.[0]?.props ?? {};
    const Shell = config.shell && !config.shell.__failed ? config.shell.default : undefined;
    if (config.shell?.__failed) notes.push(shellFallback(config.shell.__failed));
    // In its layout first; the Boundary retries the page alone if the layout throws.
    const inShell = () =>
      config.router === "next-pages"
        ? React.createElement(Shell, { Component: Page, pageProps })
        : React.createElement(Shell, null, React.createElement(Page, pageProps));
    const content =
      typeof Page === "function"
        ? React.createElement(Boundary, {
            example: {
              title: config.label,
              render: (level: number) =>
                level && Shell ? inShell() : React.createElement(Page, pageProps),
            },
            title: config.label,
            shell: Boolean(Shell),
            level: Shell ? 1 : 0,
          })
        : React.createElement(
            "pre",
            { className: "dt-error" },
            "This page has no default export or route component",
          );
    if (config.preview?.__failed) notes.push(previewFailed(config.preview.__failed));
    const page = wrapInPreview(React, () => content, config.preview, { title: config.label });
    ReactDOM.createRoot(root).render(React.createElement("div", { className: "dt-page" }, page()));
    startReporting(root, errors, notes);
    return;
  }
  const exampleComponent = config.module?.[config.name ?? ""] ?? config.module?.default;
  const parts =
    exampleComponent && config.module
      ? compose(React.createElement, config.module, config.name ?? "")
      : undefined;
  if (config.examples?.length && exampleComponent) {
    examples = config.examples.map((ex) => ({
      title: ex.name,
      render: (level: number) =>
        level === PARTS && parts && ex.children === undefined
          ? parts.wrap(
              React.createElement(
                exampleComponent,
                { ...parts.props, ...ex.props },
                ...parts.children,
              ),
            )
          : React.createElement(
              exampleComponent,
              ex.props ?? {},
              level ? (ex.children ?? config.label) : undefined,
            ),
    }));
  } else if (config.stories) {
    examples = examplesFromStories(React, config.stories, config.label);
  } else {
    const component = config.module?.[config.name ?? ""] ?? config.module?.default;
    if (!component) problem = `${config.name} isn't exported from its file`;
    else
      examples = examplesFromProps(
        React,
        component,
        config.props ?? {},
        config.label,
        config.name ?? "",
        parts,
      );
  }

  const tree = React.createElement(
    "div",
    { className: "dt-grid" },
    problem
      ? React.createElement("pre", { className: "dt-error" }, problem)
      : examples.map((ex, i) =>
          React.createElement(
            "figure",
            { key: i, className: "dt-example" },
            React.createElement(
              "div",
              {
                className: "dt-slot",
                ...(FILLS_WIDTH.test(config.name ?? "") ? { style: { width: 240 } } : {}),
              },
              React.createElement(Boundary, {
                example: ex,
                title: ex.title,
                level: parts ? PARTS : VOID_NAME.test(config.name ?? "") ? 0 : 1,
              }),
            ),
            React.createElement("figcaption", null, ex.title),
          ),
        ),
  );
  if (config.preview?.__failed) notes.push(previewFailed(config.preview.__failed));
  const framed = wrapInPreview(React, () => tree, config.preview, { title: config.label });
  ReactDOM.createRoot(root).render(framed());

  startReporting(root, errors, notes);
}
