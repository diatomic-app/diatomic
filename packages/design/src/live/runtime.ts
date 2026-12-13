/**
 * Runs in the preview's frame for one of the project's own components, bundled with the
 * project's React. It renders the component in each of its variants (or the component's
 * Storybook stories, when it has some), catches errors per example, checks text contrast, and
 * tells the canvas its size and findings.
 *
 * It imports nothing: the entry passes in the project's React, so the component and the
 * runtime share one copy.
 */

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
}

interface Example {
  title: string;
  render: (withChildren: boolean) => unknown;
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
        render: (withChildren) =>
          withChildren
            ? React.createElement(component, p, size && /icon/.test(size) ? "★" : label)
            : React.createElement(component, { "aria-label": label, placeholder: label, ...p }),
      });
    }
  }
  return out;
}

export function mount(React: AnyReact, ReactDOM: AnyReact, config: MountConfig): void {
  const root = document.getElementById("root") as HTMLElement;
  const findings: string[] = [];
  const errors: string[] = [];

  // One error boundary per example: a component that throws shows its error and nothing else
  // breaks. If it threw with children, it gets one more try without (inputs and the like).
  class Boundary extends React.Component {
    // biome-ignore lint/suspicious/noExplicitAny: React class component props.
    constructor(props: any) {
      super(props);
      this.state = { error: null, bare: !props.children };
    }
    static getDerivedStateFromError(error: Error) {
      return { error };
    }
    componentDidCatch(error: Error) {
      // biome-ignore lint/suspicious/noExplicitAny: React class component state.
      const self = this as any;
      if (!self.state.bare) self.setState({ error: null, bare: true });
      else errors.push(`${self.props.title}: ${error.message}`);
    }
    render() {
      // biome-ignore lint/suspicious/noExplicitAny: React class component.
      const self = this as any;
      if (self.state.error && self.state.bare)
        return React.createElement("pre", { className: "dt-error" }, String(self.state.error));
      // It threw with children: render nothing until componentDidCatch retries it bare.
      if (self.state.error) return null;
      return self.props.example.render(!self.state.bare);
    }
  }

  // After React and fonts settle: note examples that render nothing, check contrast, report.
  function reportLater(): void {
    const report = () => {
      findings.length = 0;
      for (const slot of Array.from(document.querySelectorAll<HTMLElement>(".dt-slot, .dt-page"))) {
        const box = slot.getBoundingClientRect();
        if (slot.childElementCount === 0 || box.height < 2)
          findings.push(
            "Renders nothing on its own. Add a story or an example to show it with content.",
          );
      }
      findings.push(...contrastProblems(root));
      const grid = (root.firstElementChild ?? root).getBoundingClientRect();
      parent.postMessage(
        {
          type: "diatomic:frame",
          // The content's own size: the page's would include the frame's current size.
          height: Math.ceil(grid.height),
          width: Math.ceil(grid.width),
          findings: [...new Set(findings)],
          errors,
        },
        "*",
      );
    };
    let timer = 0;
    const later = () => {
      clearTimeout(timer);
      timer = window.setTimeout(report, 60);
    };
    later();
    window.addEventListener("load", later);
    new ResizeObserver(later).observe(root);
  }

  let examples: Example[] = [];
  let problem = "";
  if (config.page) {
    const Page = config.module?.default;
    const content =
      typeof Page === "function"
        ? React.createElement(Boundary, {
            example: { title: config.label, render: () => React.createElement(Page) },
            title: config.label,
            children: null,
          })
        : React.createElement("pre", { className: "dt-error" }, "This page has no default export");
    ReactDOM.createRoot(root).render(React.createElement("div", { className: "dt-page" }, content));
    reportLater();
    return;
  }
  if (config.stories) {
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
              { className: "dt-slot" },
              React.createElement(Boundary, {
                example: ex,
                title: ex.title,
                children: VOID_NAME.test(config.name ?? "") ? null : true,
              }),
            ),
            React.createElement("figcaption", null, ex.title),
          ),
        ),
  );
  ReactDOM.createRoot(root).render(tree);

  reportLater();
}

// ---- Contrast -----------------------------------------------------------------------------

const ctx = (() => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  return canvas.getContext("2d", { willReadFrequently: true });
})();

/** Any CSS color (oklch, color-mix, named …) as sRGB plus alpha, via a 1×1 canvas. */
function rgba(color: string): [number, number, number, number] | undefined {
  if (!ctx || !color || color === "transparent") return undefined;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return [r ?? 0, g ?? 0, b ?? 0, (a ?? 0) / 255];
}

function luminance([r, g, b]: [number, number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function backgroundOf(el: Element | null): [number, number, number, number] {
  for (let node = el; node; node = node.parentElement) {
    const bg = rgba(getComputedStyle(node).backgroundColor);
    if (bg && bg[3] > 0.95) return bg;
  }
  return rgba(getComputedStyle(document.body).backgroundColor) ?? [255, 255, 255, 1];
}

/** Text below WCAG 2.2 AA contrast: 4.5:1, or 3:1 for large text. */
function contrastProblems(root: HTMLElement): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || !node.textContent?.trim() || el.closest(".dt-error, figcaption")) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || Number(style.opacity) === 0) continue;
    if (el.closest("[disabled], [aria-disabled='true']")) continue;
    const fg = rgba(style.color);
    if (!fg) continue;
    const bg = backgroundOf(el);
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = Number.parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    if (ratio < need)
      out.push(
        `Text "${node.textContent.trim().slice(0, 24)}" has contrast ${ratio.toFixed(2)}:1 (needs ${need}:1)`,
      );
  }
  return out;
}
