/**
 * Runs in the frame for one of the project's Solid components, with the project's Solid:
 * renders the component once per variant (or per Storybook story) inside its own
 * ErrorBoundary, and reports to the canvas (frame-core).
 */

import {
  dataHint,
  detectOverlay,
  type FrameExample,
  MAX_VALUES,
  overlayCallbacks,
  previewFailed,
  providerHint,
  startReporting,
  VOID_NAME,
} from "./frame-core.js";

// biome-ignore lint/suspicious/noExplicitAny: Solid comes from the project, untyped here.
type AnySolid = any;

export interface SolidMountConfig {
  module?: Record<string, unknown>;
  name?: string;
  props?: Record<string, string[]>;
  stories?: Record<string, unknown>;
  label: string;
  page?: boolean;
  /** Saved example data: rendered instead of the guessed variants (or the page's props). */
  examples?: FrameExample[];
  /** The project's frame wrapper, if any. */
  preview?: { default?: unknown; __failed?: string };
}

interface Example {
  title: string;
  /** Makes the example's content, inside Solid's reactive root. */
  view: () => unknown;
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountSolid(
  Solid: AnySolid,
  render: (view: () => unknown, target: HTMLElement) => void,
  config: SolidMountConfig,
): void {
  const { createComponent, ErrorBoundary } = Solid;
  const root = document.getElementById("root") as HTMLElement;
  const errors: string[] = [];
  const notes: string[] = [];
  if (config.preview?.__failed) notes.push(previewFailed(config.preview.__failed));
  const recordError = (title: string, message: string) => {
    errors.push(`${title}: ${message}`);
    const hint = providerHint(message, Boolean(config.preview)) ?? dataHint(message);
    if (hint && !notes.includes(hint)) notes.push(hint);
  };

  const show = (target: HTMLElement, title: string, view: () => unknown) => {
    try {
      render(
        () =>
          createComponent(ErrorBoundary, {
            fallback: (error: Error) => {
              recordError(title, error.message);
              return el("pre", "dt-error", String(error));
            },
            get children() {
              return view();
            },
          }),
        target,
      );
    } catch (error) {
      target.replaceChildren(el("pre", "dt-error", String(error)));
      recordError(title, (error as Error).message);
    }
  };

  if (config.page) {
    const page = el("div", "dt-page");
    root.replaceChildren(page);
    const Page = config.module?.default;
    const pageProps = config.examples?.[0]?.props ?? {};
    if (Page) show(page, config.label, () => createComponent(Page, pageProps));
    else page.append(el("pre", "dt-error", "This page has no default export"));
    startReporting(root, errors, notes);
    return;
  }

  const examples: Example[] = [];
  let problem = "";
  const exampleComponent = config.module?.[config.name ?? ""] ?? config.module?.default;
  const renderSolidExample = (component: AnySolid, raw: Record<string, unknown>) => {
    const overlay = detectOverlay(config.name ?? "", raw);
    if (!overlay || typeof Solid.createSignal !== "function") {
      return createComponent(component, raw);
    }
    const [isOpen, setIsOpen] = Solid.createSignal(overlay.initialOpen);
    const callbacks = overlayCallbacks(setIsOpen, raw);
    return () => {
      if (isOpen()) {
        return createComponent(component, {
          ...callbacks,
          get [overlay.openProp]() {
            return isOpen();
          },
        });
      }
      const btn = el("button", "");
      btn.setAttribute("type", "button");
      btn.setAttribute(
        "style",
        "padding:6px 12px;border:1px solid rgba(128,128,128,.4);border-radius:6px;background:transparent;color:inherit;cursor:pointer",
      );
      btn.textContent = `Open ${config.label}`;
      btn.addEventListener("click", () => setIsOpen(true));
      return btn;
    };
  };

  if (config.examples?.length && exampleComponent) {
    for (const ex of config.examples)
      examples.push({
        title: ex.name,
        view: () =>
          renderSolidExample(exampleComponent, {
            children: ex.children ?? config.label,
            ...(ex.props ?? {}),
          }),
      });
  } else if (config.stories) {
    const meta = (config.stories.default ?? {}) as AnySolid;
    for (const [key, value] of Object.entries(config.stories)) {
      if (key === "default" || key === "__namedExportsOrder") continue;
      const story = (typeof value === "function" ? { render: value } : (value ?? {})) as AnySolid;
      const args = { ...(meta.args ?? {}), ...(story.args ?? {}) };
      const custom = story.render ?? meta.render;
      if (!custom && !meta.component) continue;
      examples.push({
        title: story.name ?? key.replace(/([a-z])([A-Z])/g, "$1 $2"),
        view: () =>
          custom
            ? custom(args)
            : createComponent(meta.component, { children: config.label, ...args }),
      });
    }
  } else {
    const component = config.module?.[config.name ?? ""] ?? config.module?.default;
    if (!component) problem = `${config.name} isn't exported from its file`;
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
            : { children: config.label };
          if (mainKey && main !== undefined) p[mainKey] = main;
          if (sizeKey && size !== undefined) p[sizeKey] = size;
          examples.push({
            title: [main, size].filter((v) => v !== undefined).join(" · ") || (config.name ?? ""),
            view: () => renderSolidExample(component, p),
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
    show(slot, ex.title, ex.view);
  }
  startReporting(root, errors, notes);
}
