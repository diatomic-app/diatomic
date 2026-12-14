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
/** The height a component frame stops at when its content is sized by the window. */
const COMPONENT_VIEWPORT = 480;

let previous: { viewport: number; height: number } | undefined;
let frozen: number | undefined;

/**
 * The height to give a component frame. Content sized by the window (height: 100vh) grows with
 * the frame, so fitting the frame to it grows it again, without end: when the content grows by
 * exactly as much as the frame did, stop at a fixed height.
 */
export function stableHeight(height: number, viewport = window.innerHeight): number {
  if (frozen !== undefined) return frozen;
  const loop =
    previous !== undefined &&
    viewport > previous.viewport &&
    height > viewport - 2 &&
    Math.abs(height - viewport - (previous.height - previous.viewport)) <= 1;
  previous = { viewport, height };
  if (!loop) return height;
  frozen = Math.max(viewport, COMPONENT_VIEWPORT);
  return frozen;
}

/** Forget the loop state (tests). */
export function resetStableHeight(): void {
  previous = undefined;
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
        height: page ? BROWSER.height : stableHeight(Math.ceil(grid.height)),
        width: page ? BROWSER.width : Math.ceil(grid.width),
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
  for (let node = el; node; node = node.parentElement) {
    const bg = rgba(getComputedStyle(node).backgroundColor);
    if (bg && bg[3] > 0.95) return bg;
  }
  // Nothing opaque behind it: the frame shows on the canvas, which is white.
  return [255, 255, 255, 1];
}

/** Text below WCAG 2.2 AA contrast: 4.5:1, or 3:1 for large text. */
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
    const need = large ? 3 : 4.5;
    if (ratio < need)
      out.push(
        `Text "${node.textContent.trim().slice(0, 24)}" has contrast ${ratio.toFixed(2)}:1 (needs ${need}:1)`,
      );
  }
  return out;
}
