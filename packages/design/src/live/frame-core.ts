/**
 * The part of a live frame that doesn't depend on the framework: once the component has
 * rendered, note examples that render nothing, check text contrast, and tell the canvas the
 * frame's size, findings and errors. Every framework's mount code calls startReporting.
 */

/**
 * Report now and whenever the frame's content changes size. `errors` and `notes` (findings that
 * aren't about the component, such as a layout that fell back) may grow later.
 */
/** The browser window a page frame shows, by default: a common desktop size. */
export const BROWSER = { width: 1280, height: 800 };
/** The device sizes the canvas can show pages at. */
export const DEVICES = {
  desktop: BROWSER,
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
} as const;
let device: Size = BROWSER;

/** Show pages at this window size: the canvas's device toggle. */
export function setDevice(size: Size): void {
  device = { width: size.width, height: size.height };
  const style = document.documentElement.style;
  style.setProperty("--dt-page-w", `${device.width}px`);
  style.setProperty("--dt-page-h", `${device.height}px`);
}
/**
 * Light or dark, as the canvas chose. Theme code that asks matchMedia for prefers-color-scheme
 * (a "system" theme) is told the chosen mode, and for themes switched by a class (Tailwind's and
 * shadcn's `.dark`) the root gets `dark`, and gets it back if the app's own theme code takes it
 * away. The last mode is kept, so the next frame starts in it before the canvas says so.
 */
const MODE_KEY = "dt-frame-mode";
let dark = false;
const schemeListeners = new Set<(e: { matches: boolean; media: string }) => void>();
let addedDark = false;

function applyMode(): void {
  const root = document.documentElement;
  if (dark) {
    root.style.colorScheme = "dark";
    if (!root.classList.contains("dark")) {
      root.classList.add("dark");
      addedDark = true;
    }
    root.classList.remove("light");
  } else if (addedDark) {
    root.style.colorScheme = "";
    root.classList.remove("dark");
    addedDark = false;
  }
}

/** Show the frame in dark or light mode: the canvas's Light / Dark toggle. */
export function setMode(mode: "light" | "dark"): void {
  if ((mode === "dark") === dark) return;
  dark = mode === "dark";
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {}
  applyMode();
  for (const listener of schemeListeners)
    listener({ matches: dark, media: "(prefers-color-scheme: dark)" });
}

function followMode(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  try {
    dark = localStorage.getItem(MODE_KEY) === "dark";
  } catch {}
  const original = window.matchMedia?.bind(window);
  if (original)
    window.matchMedia = (query: string) => {
      const m = /prefers-color-scheme:\s*(dark|light)/.exec(query);
      if (!m) return original(query);
      const wantsDark = m[1] === "dark";
      const list = {
        media: query,
        onchange: null as ((e: unknown) => void) | null,
        get matches() {
          return dark === wantsDark;
        },
        addEventListener: (_: string, fn: (e: unknown) => void) => schemeListeners.add(wrap(fn)),
        removeEventListener: (_: string, fn: (e: unknown) => void) =>
          schemeListeners.delete(wrapped.get(fn) ?? fn),
        addListener: (fn: (e: unknown) => void) => schemeListeners.add(wrap(fn)),
        removeListener: (fn: (e: unknown) => void) => schemeListeners.delete(wrapped.get(fn) ?? fn),
        dispatchEvent: () => true,
      };
      const wrapped = new Map<
        (e: unknown) => void,
        (e: { matches: boolean; media: string }) => void
      >();
      function wrap(fn: (e: unknown) => void) {
        const w = (e: { matches: boolean; media: string }) =>
          fn({ ...e, matches: dark === wantsDark, media: query });
        wrapped.set(fn, w);
        return w;
      }
      schemeListeners.add((e) =>
        list.onchange?.({ ...e, matches: dark === wantsDark, media: query }),
      );
      return list as unknown as MediaQueryList;
    };
  applyMode();
  new MutationObserver(() => {
    if (dark && !document.documentElement.classList.contains("dark")) applyMode();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
}
followMode();

/** The frame's current mode, as reported to the canvas. */
export function currentMode(): "light" | "dark" {
  return dark ? "dark" : "light";
}

/** The height a component frame stops at when its content is sized by the window. */
const COMPONENT_VIEWPORT = 480;

type Size = { width: number; height: number };
let history: { size: Size; viewport: Size; at: number }[] = [];
let frozen: Size | undefined;

/**
 * The size to give a component frame. Fitting a frame to its content can feed back: content
 * sized by the window (height: 100vh) grows each time the frame does, and content laid out by
 * the window's width (media queries) can flip between two sizes. Either way the frame would
 * change without end, so it stops: at a fixed height when the content grows by exactly as much
 * as the frame did, or at the larger of the two sizes when it flips between them.
 */
export function stableSize(
  size: Size,
  viewport: Size = { width: window.innerWidth, height: window.innerHeight },
  at: number = performance.now(),
): Size {
  if (frozen) return frozen;
  const last = history.at(-1);
  const before = history.at(-2);
  history = [...history.slice(-3), { size, viewport, at }];
  const grows =
    last !== undefined &&
    viewport.height > last.viewport.height &&
    size.height > viewport.height - 2 &&
    Math.abs(size.height - viewport.height - (last.size.height - last.viewport.height)) <= 1;
  if (grows) {
    frozen = { width: size.width, height: Math.max(viewport.height, COMPONENT_VIEWPORT) };
    return frozen;
  }
  const same = (a: Size, b: Size) =>
    Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
  // Flipping fast (a loop runs every ~66ms), not a person toggling something twice.
  const flips =
    last !== undefined &&
    before !== undefined &&
    at - before.at < 1000 &&
    same(before.size, size) &&
    !same(last.size, size);
  if (flips) {
    frozen = {
      width: Math.max(size.width, last.size.width),
      height: Math.max(size.height, last.size.height),
    };
    return frozen;
  }
  return size;
}

/** The height alone, for content that only changes height. */
export function stableHeight(height: number, viewport = window.innerHeight): number {
  return stableSize({ width: 0, height }, { width: 0, height: viewport }).height;
}

/** Forget the loop state (tests). */
export function resetStableHeight(): void {
  history = [];
  frozen = undefined;
}

export function startReporting(root: HTMLElement, errors: string[], notes: string[] = []): void {
  const report = () => {
    const findings: string[] = [...notes];
    for (const slot of Array.from(document.querySelectorAll<HTMLElement>(".dt-slot, .dt-page"))) {
      const box = slot.getBoundingClientRect();
      if (slot.childElementCount === 0 || box.height < 2)
        findings.push(
          "Renders nothing on its own. Add a story or an example to show it with content.",
        );
    }
    findings.push(...contrastProblems(root));
    const grid = (root.firstElementChild ?? root).getBoundingClientRect();
    // A page shows in a browser-sized window and scrolls inside it; a component frame fits its
    // content.
    const page = Boolean(root.querySelector(".dt-page"));
    parent.postMessage(
      {
        type: "diatomic:frame",
        // The content's own size: the page's would include the frame's current size.
        ...(page
          ? device
          : stableSize({ width: Math.ceil(grid.width), height: Math.ceil(grid.height) })),
        findings: [...new Set(findings)],
        errors,
        mode: currentMode(),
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
  // Double-clicking a frame's content focuses the frame on the canvas, as on its title.
  document.addEventListener("dblclick", () => parent.postMessage({ type: "diatomic:focus" }, "*"));
  window.addEventListener("load", later);
  // Colours that animate (a mode switch, a hover) are checked once they settle.
  document.addEventListener("transitionend", later);
  // The canvas's device toggle: pages take the new window size and report it.
  window.addEventListener("message", (e) => {
    const msg = e.data as { type?: string; width?: number; height?: number } | null;
    if (msg?.type === "diatomic:mode") {
      const { mode, contrast } = msg as {
        mode?: string;
        contrast?: { text?: number; large?: number };
      };
      setMode(mode === "dark" ? "dark" : "light");
      setContrast(contrast);
      later();
      return;
    }
    if (msg?.type !== "diatomic:device" || !msg.width || !msg.height) return;
    setDevice({ width: msg.width, height: msg.height });
    later();
  });
  new ResizeObserver(later).observe(root);
}

/** Example data the agent or a person saved for a component (diatomic/examples/). */
export interface FrameExample {
  name: string;
  props?: Record<string, unknown>;
  children?: string;
  route?: { path?: string; params?: Record<string, string>; query?: Record<string, string> };
}

/** A page's app layout, as the frame got it: its module, or why it didn't load. */
export type ShellModule = Record<string, unknown> & { __failed?: string };

/** The note a page shows when its layout couldn't be used. */
export function shellFallback(reason: string): string {
  return `The app layout didn't render (${reason}), so the page shows alone.`;
}

/** A build error, said plainly when it's a common one. */
export function plainError(text: string): string {
  const pre = /Preprocessor dependency "([^"]+)" not found/.exec(text);
  if (pre)
    return `These styles need ${pre[1]}, which isn't installed. Install it in your project: npm install -D ${pre[1]}`;
  const missing = /Failed to resolve import "([^"]+)"/.exec(text);
  if (missing)
    return `It imports "${missing[1]}", which isn't installed or can't be found.\n\n${text}`;
  return text;
}

/**
 * The component's module didn't load: show why in the frame and tell the canvas. The browser's
 * own message is vague, so ask the server for the compile error.
 */
export async function failed(error: unknown, url: string): Promise<void> {
  let text = error instanceof Error ? error.message : String(error);
  try {
    const res = await fetch(`/__diatomic/error?url=${encodeURIComponent(url)}`);
    text = (await res.text()) || text;
  } catch {
    // Keep the browser's message.
  }
  const message = plainError(text).slice(0, 1200);
  const root = document.getElementById("root") as HTMLElement;
  const pre = document.createElement("pre");
  pre.className = "dt-error";
  pre.textContent = message;
  root.replaceChildren(pre);
  startReporting(root, [message]);
}

// ---- Contrast -----------------------------------------------------------------------------

let canvasContext: CanvasRenderingContext2D | null | undefined;
/** A 1×1 canvas, made on first use, so this module loads outside a browser (tests). */
function context(): CanvasRenderingContext2D | null {
  if (canvasContext === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    canvasContext = canvas.getContext("2d", { willReadFrequently: true });
  }
  return canvasContext;
}

/** Any CSS color (oklch, color-mix, named …) as sRGB plus alpha, via a 1×1 canvas. */
function rgba(color: string): [number, number, number, number] | undefined {
  const ctx = color && color !== "transparent" ? context() : null;
  if (!ctx) return undefined;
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
  // See-through backgrounds (bg-input/30) are blended over what's behind them.
  const layers: [number, number, number, number][] = [];
  let base: [number, number, number, number] | undefined;
  for (let node = el; node; node = node.parentElement) {
    const bg = rgba(getComputedStyle(node).backgroundColor);
    if (!bg || bg[3] === 0) continue;
    if (bg[3] > 0.95) {
      base = bg;
      break;
    }
    layers.push(bg);
  }
  // Nothing opaque behind it: the frame shows on the canvas, white or, in dark mode, near black.
  let out = base ?? (dark ? [11, 11, 13, 1] : [255, 255, 255, 1]);
  for (const [r, g, b, a] of layers.reverse())
    out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a), 1];
  return out;
}

/** Minimum text contrast: WCAG 2.2 AA, or stricter when the workspace's rule sets say so. */
const need = { text: 4.5, large: 3 };

/** Use the workspace's thresholds; they can only be stricter than WCAG AA. */
export function setContrast(contrast?: { text?: number; large?: number }): void {
  if (typeof contrast?.text === "number" && contrast.text >= 4.5)
    need.text = Math.min(contrast.text, 21);
  if (typeof contrast?.large === "number" && contrast.large >= 3)
    need.large = Math.min(contrast.large, 21);
}

/** Text below the contrast minimum: 4.5:1, or 3:1 for large text, unless rule sets raise it. */
export function contrastProblems(root: HTMLElement): string[] {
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
    const min = large ? need.large : need.text;
    if (ratio < min)
      out.push(
        `Text "${node.textContent.trim().slice(0, 24)}" has contrast ${(Math.floor(ratio * 100) / 100).toFixed(2)}:1 (needs ${min}:1)`,
      );
  }
  return out;
}
