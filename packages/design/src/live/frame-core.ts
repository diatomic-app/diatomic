/**
 * The part of a live frame that doesn't depend on the framework: once the component has
 * rendered, note examples that render nothing, check text contrast, and tell the canvas the
 * frame's size, findings and errors. Every framework's mount code calls startReporting.
 */

import { startPicking } from "./picker.js";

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
export type DeviceName = keyof typeof DEVICES;
let device: Size = BROWSER;
let deviceName: DeviceName = "desktop";

/** Show a page or component at this viewport size: the frame's device toggle. */
export function setDevice(size: Size, name?: DeviceName): void {
  device = { width: size.width, height: size.height };
  if (name && name in DEVICES) {
    deviceName = name;
  } else {
    deviceName =
      size.width <= DEVICES.mobile.width
        ? "mobile"
        : size.width <= DEVICES.tablet.width
          ? "tablet"
          : "desktop";
  }
  resetStableHeight();
  if (typeof document === "undefined" || !document.documentElement) return;
  const root = document.documentElement;
  root.dataset.device = deviceName;
  root.style.setProperty("--dt-page-w", `${device.width}px`);
  root.style.setProperty("--dt-page-h", `${device.height}px`);
}

/** The frame's current viewport preset, as reported to the canvas. */
export function currentDevice(): DeviceName {
  return deviceName;
}
/**
 * Light or dark, as the canvas chose. Theme code that asks matchMedia for prefers-color-scheme
 * (a "system" theme) is told the chosen mode, and themes switched by classes (Tailwind, shadcn,
 * next-themes), data attributes (`data-theme`, `data-mode`, `data-color-scheme`, etc.) or CSS
 * `color-scheme` are updated in both directions — and re-asserted if the app's own theme code
 * changes them back. The last mode is kept per frame, so a reload starts in it before the canvas
 * says so.
 */
const MODE_KEY =
  typeof location !== "undefined" ? `dt-frame-mode:${location.pathname}` : "dt-frame-mode";
const THEME_ATTRS = ["data-theme", "data-mode", "data-color-scheme"] as const;
const OPTIONAL_THEME_ATTRS = ["data-bs-theme", "data-mantine-color-scheme"] as const;
const MODE_WATCH_ATTRS = ["class", "style", ...THEME_ATTRS, ...OPTIONAL_THEME_ATTRS];
let dark = false;
let applyingMode = false;
const schemeListeners = new Set<(e: { matches: boolean; media: string }) => void>();
const modeHooks = new Set<() => void>();

export interface ThemeTarget {
  style: { colorScheme: string };
  classList: {
    contains(name: string): boolean;
    add(name: string): void;
    remove(name: string): void;
  };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

export interface ThemeBodyTarget {
  classList: {
    contains(name: string): boolean;
    add(name: string): void;
    remove(name: string): void;
  };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

/**
 * Apply light or dark mode to a document root (and optional body). Idempotent: only writes
 * attributes/classes/styles that actually differ, so observing mutations won't loop.
 */
export function applyThemeMode(
  mode: "light" | "dark",
  root: ThemeTarget,
  body?: ThemeBodyTarget | null,
): boolean {
  const opposite = mode === "dark" ? "light" : "dark";
  let changed = false;

  if (root.style.colorScheme !== mode) {
    root.style.colorScheme = mode;
    changed = true;
  }

  if (root.classList.contains(opposite)) {
    root.classList.remove(opposite);
    changed = true;
  }
  if (!root.classList.contains(mode)) {
    root.classList.add(mode);
    changed = true;
  }

  for (const attr of THEME_ATTRS) {
    const cur = root.getAttribute(attr);
    // Preserve custom named themes (e.g. data-theme="corporate"); only control empty or light/dark.
    if (cur === null || cur === "" || cur === "light" || cur === "dark") {
      if (cur !== mode) {
        root.setAttribute(attr, mode);
        changed = true;
      }
    }
  }

  for (const attr of OPTIONAL_THEME_ATTRS) {
    if (root.getAttribute(attr) === opposite) {
      root.setAttribute(attr, mode);
      changed = true;
    }
  }

  if (body) {
    if (body.classList.contains(opposite)) {
      body.classList.remove(opposite);
      body.classList.add(mode);
      changed = true;
    }
    for (const attr of [...THEME_ATTRS, ...OPTIONAL_THEME_ATTRS]) {
      if (body.getAttribute(attr) === opposite) {
        body.setAttribute(attr, mode);
        changed = true;
      }
    }
  }

  return changed;
}

function applyMode(): void {
  if (typeof document === "undefined" || !document.documentElement || applyingMode) return;
  applyingMode = true;
  try {
    applyThemeMode(dark ? "dark" : "light", document.documentElement, document.body);
  } finally {
    applyingMode = false;
  }
}

/** Show the frame in dark or light mode: the canvas's Light / Dark toggle. */
export function setMode(mode: "light" | "dark"): void {
  const next = mode === "dark";
  const changed = next !== dark;
  dark = next;
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {}
  applyMode();
  if (changed) {
    for (const listener of schemeListeners)
      listener({ matches: dark, media: "(prefers-color-scheme: dark)" });
  }
  for (const hook of modeHooks) hook();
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
  const reassert = () => {
    if (!applyingMode) applyMode();
  };
  new MutationObserver(reassert).observe(document.documentElement, {
    attributes: true,
    attributeFilter: MODE_WATCH_ATTRS,
  });
  if (document.body) {
    new MutationObserver(reassert).observe(document.body, {
      attributes: true,
      attributeFilter: MODE_WATCH_ATTRS,
    });
  }
  window.addEventListener("message", (e) => {
    const msg = e.data as {
      type?: string;
      mode?: string;
      contrast?: { text?: number; large?: number };
    } | null;
    if (msg?.type !== "diatomic:mode") return;
    setMode(msg.mode === "dark" ? "dark" : "light");
    setContrast(msg.contrast);
  });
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
let frozenLoop: { h: boolean; w: boolean; offsetH: number; offsetW: number } | undefined;
/** When the person last clicked, typed or dragged inside the frame. */
let interactedAt = Number.NEGATIVE_INFINITY;
/** How long after an interaction a size change counts as the person's doing, not a loop. */
const INTERACTION_MS = 1500;

/**
 * The person did something in the frame (opened an accordion, a menu, a dialog). Whatever size
 * the content takes next is theirs, so forget any size the loop guard had settled on: the frame
 * may grow or shrink again. A viewport-bound loop freeze (e.g. min-h-svh / 100vh inside padding)
 * stays armed until the content actually moves away from its viewport offset.
 */
export function noteInteraction(at: number = performance.now()): void {
  interactedAt = at;
  if (!frozenLoop) {
    frozen = undefined;
    history = [];
  }
}

/** Whether the person interacted with the frame just now. */
export function interactedRecently(at: number = performance.now()): boolean {
  return at - interactedAt < INTERACTION_MS;
}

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
  if (frozen) {
    if (frozenLoop && interactedRecently(at)) {
      const stillH =
        !frozenLoop.h ||
        (size.height > viewport.height - 2 &&
          Math.abs(size.height - viewport.height - frozenLoop.offsetH) <= 2);
      const stillW =
        !frozenLoop.w ||
        (size.width > viewport.width - 2 &&
          Math.abs(size.width - viewport.width - frozenLoop.offsetW) <= 2);
      if (!stillH || !stillW) {
        frozen = undefined;
        frozenLoop = undefined;
        history = [{ size, viewport, at }];
        return size;
      }
    }
    return frozen;
  }
  const last = history.at(-1);
  const before = history.at(-2);
  history = [...history.slice(-3), { size, viewport, at }];
  const growsH =
    last !== undefined &&
    viewport.height > last.viewport.height &&
    size.height > viewport.height - 2 &&
    Math.abs(size.height - viewport.height - (last.size.height - last.viewport.height)) <= 1;
  const growsW =
    last !== undefined &&
    viewport.width > last.viewport.width &&
    size.width > viewport.width - 2 &&
    Math.abs(size.width - viewport.width - (last.size.width - last.viewport.width)) <= 1;
  if (growsH || growsW) {
    frozen = {
      width: growsW ? last.viewport.width : size.width,
      height: growsH ? Math.max(viewport.height, COMPONENT_VIEWPORT) : size.height,
    };
    frozenLoop = {
      h: growsH,
      w: growsW,
      offsetH: size.height - viewport.height,
      offsetW: size.width - viewport.width,
    };
    return frozen;
  }
  const same = (a: Size, b: Size) =>
    Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
  // Flipping fast (a loop runs every ~66ms), not a person toggling something twice.
  const flips =
    !interactedRecently(at) &&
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
    frozenLoop = undefined;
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
  frozenLoop = undefined;
  interactedAt = Number.NEGATIVE_INFINITY;
}

type Box = {
  top: number;
  left: number;
  bottom: number;
  right: number;
  width: number;
  height: number;
};

/** Room left around an overlay that is placed by the window, such as a centred dialog. */
const OVERLAY_MARGIN = 32;
/** Room past the far edge of a menu or popover. */
const ANCHORED_MARGIN = 8;
/** An element this far above or left of the frame was put there to be out of sight. */
const PARKED = 2000;

/**
 * Whether an overlay sits where its trigger is (a menu, a popover, a tooltip), so its far edge
 * is what the frame must reach. Overlays placed by the window instead (a centred dialog, a toast
 * pinned to a corner) move when the frame resizes, so only their size counts.
 */
function anchored(el: Element, position: string, box: Box, viewport: Size): boolean {
  if (position === "absolute") return true;
  if (el.hasAttribute("data-radix-popper-content-wrapper")) return true;
  // Centred in the window, like most dialogs: it moves as the frame grows.
  const centred =
    Math.abs(box.top - (viewport.height - box.bottom)) <= 2 &&
    Math.abs(box.left - (viewport.width - box.right)) <= 2;
  if (centred) return false;
  const style = (el as HTMLElement).style;
  // Placed by script next to its trigger (Floating UI, Popper): an inline top or transform.
  return style?.top !== "" || style?.transform !== "";
}

export interface ContentLayout extends Size {
  shiftX: number;
  shiftY: number;
}

/**
 * The size and offset a component frame needs: its content, plus any overlay it opened.
 * Menus, popovers and dialogs are often drawn outside the content (in a portal on the body, or
 * positioned absolutely), including to the left or above the trigger (e.g. right-aligned dropdowns).
 * Shifting the root by `shiftX`/`shiftY` keeps left/top-extending overlays inside the frame while
 * keeping `box.left - grid.left` invariant across reports so the frame never oscillates.
 */
export function contentLayout(
  grid: Box,
  overlays: { box: Box; position: string; el: Element }[],
  viewport: Size,
): ContentLayout {
  let shiftX = 0;
  let shiftY = 0;
  let rightExtent = grid.width;
  let bottomExtent = grid.height;
  let modalWidth = 0;
  let modalHeight = 0;
  for (const { box, position, el } of overlays) {
    if (isEmpty(box)) continue;
    // A backdrop is exactly the window's size, whatever that is, so it says nothing about the room
    // the content needs. (A dialog bigger than the frame is not a backdrop.)
    if (position !== "modal" && isFullViewport(box, viewport)) continue;
    if (position !== "modal" && anchored(el, position, box, viewport)) {
      // A little room past its edge, so its shadow and border aren't cut off — only when it
      // actually extends outside the grid (not an icon or label positioned inside an input).
      if (box.left < grid.left) shiftX = Math.max(shiftX, grid.left - box.left + ANCHORED_MARGIN);
      if (box.top < grid.top) shiftY = Math.max(shiftY, grid.top - box.top + ANCHORED_MARGIN);
      if (box.right > grid.right)
        rightExtent = Math.max(rightExtent, box.right - grid.left + ANCHORED_MARGIN);
      if (box.bottom > grid.bottom)
        bottomExtent = Math.max(bottomExtent, box.bottom - grid.top + ANCHORED_MARGIN);
    } else {
      // A bar or side panel stretched across the window would follow the frame as it grows, so
      // it gets the size it has in a real window.
      const across = Math.abs(box.width - viewport.width) <= 2;
      const down = Math.abs(box.height - viewport.height) <= 2;
      modalWidth = Math.max(modalWidth, across ? device.width : box.width + OVERLAY_MARGIN * 2);
      modalHeight = Math.max(modalHeight, down ? device.height : box.height + OVERLAY_MARGIN * 2);
    }
  }
  return {
    width: Math.ceil(Math.max(shiftX + rightExtent, modalWidth)),
    height: Math.ceil(Math.max(shiftY + bottomExtent, modalHeight)),
    shiftX: Math.ceil(shiftX),
    shiftY: Math.ceil(shiftY),
  };
}

/**
 * The window a component runs in: a browser window of the chosen device, or larger when its
 * content is. The canvas shows only the part the content takes up. In a window as small as the
 * component, media queries pick the phone layout, heights in vh collapse, and menus have no room
 * to open where they would in the app. An overlay placed by the window (a centred dialog, a
 * toast) would sit outside the part that shows, so while one is open the window fits the frame.
 */
export function componentWindow(
  size: Size,
  overlays: { box: Box; position: string; el: Element }[],
  viewport: Size,
): Size {
  const placedByWindow = overlays.some(
    ({ box, position, el }) =>
      !isEmpty(box) &&
      (position === "modal" ||
        (!isFullViewport(box, viewport) && !anchored(el, position, box, viewport))),
  );
  if (placedByWindow) return size;
  return {
    width: Math.max(size.width, device.width),
    height: Math.max(size.height, device.height),
  };
}

/** The size a component frame needs: its content, plus any overlay it opened. */
export function contentSize(
  grid: Box,
  overlays: { box: Box; position: string; el: Element }[],
  viewport: Size,
): Size {
  const { width, height } = contentLayout(grid, overlays, viewport);
  return { width, height };
}

/** Whether an element sits inside an ancestor that clips its overflow. */
function clipped(el: Element): boolean {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const style = getComputedStyle(p);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") return true;
    if (style.position === "fixed") return false;
  }
  return false;
}

function isEmpty(box: Box): boolean {
  return box.width < 1 || box.height < 1;
}

function isFullViewport(box: Box, viewport: Size): boolean {
  return Math.abs(box.width - viewport.width) <= 2 && Math.abs(box.height - viewport.height) <= 2;
}

function modalBox(el: Element, rect: Box): Box {
  const width = Math.max(rect.width, Math.min(el.scrollWidth || 0, 1200));
  const height = Math.max(rect.height, Math.min(el.scrollHeight || 0, 900));
  return {
    top: rect.top,
    left: rect.left,
    width,
    height,
    right: rect.left + width,
    bottom: rect.top + height,
  };
}

/** Whether a computed style hides an overlay visually (so it shouldn't resize or constrain the frame). */
export function isHiddenOverlayStyle(
  style: Pick<CSSStyleDeclaration, "display" | "visibility" | "opacity">,
): boolean {
  if (style.display === "none" || style.visibility === "hidden") return true;
  const opacity = Number.parseFloat(style.opacity);
  return Number.isFinite(opacity) && opacity <= 0;
}

/** Overlays shown in the frame right now: anything positioned out of the normal flow. */
function overlaysIn(
  root: HTMLElement,
  viewport: Size,
): { box: Box; position: string; el: Element }[] {
  const found: { box: Box; position: string; el: Element }[] = [];
  const all = document.body.getElementsByTagName("*");
  // A component frame holds a handful of elements; stop early on a huge one rather than stall.
  for (let i = 0; i < all.length && i < 3000; i++) {
    const el = all[i] as Element;
    if (
      el === root ||
      el.tagName === "SCRIPT" ||
      el.tagName === "STYLE" ||
      el.closest(".dt-pick-ui")
    )
      continue;
    const style = getComputedStyle(el);
    if (style.position !== "fixed" && style.position !== "absolute") continue;
    if (isHiddenOverlayStyle(style)) continue;
    // Inside something that clips it (a carousel, a scroll area), a bigger frame wouldn't show
    // it anyway.
    if (style.position === "absolute" && clipped(el)) continue;
    const rect = el.getBoundingClientRect();
    // Parked far off screen to measure text or for screen readers (Recharts does this).
    if (rect.bottom < -PARKED || rect.right < -PARKED) continue;
    // A full-viewport fixed wrapper (e.g. `fixed inset-0 flex items-center justify-center`) is
    // a modal backdrop; measure its visible inner dialog children so modals aren't clipped.
    if (style.position === "fixed" && isFullViewport(rect, viewport)) {
      for (const child of Array.from(el.children)) {
        if (child.tagName === "SCRIPT" || child.tagName === "STYLE") continue;
        const cStyle = getComputedStyle(child);
        if (isHiddenOverlayStyle(cStyle)) continue;
        const cRect = child.getBoundingClientRect();
        if (cRect.width < 1 || cRect.height < 1 || isFullViewport(cRect, viewport)) continue;
        found.push({ box: modalBox(child, cRect), position: "modal", el: child });
      }
      continue;
    }
    const isDialog =
      el.tagName === "DIALOG" ||
      el.getAttribute("role") === "dialog" ||
      el.getAttribute("role") === "alertdialog";
    found.push({
      box: isDialog ? modalBox(el, rect) : rect,
      position: isDialog && style.position === "fixed" ? "modal" : style.position,
      el,
    });
  }
  return found;
}

/**
 * Examples are as wide as their content, but an element with container queries has no content
 * width, so a card or form built with them would be squeezed to nothing. Give those a width.
 */
const CONTAINER_WIDTH = 360;
function widenContainers(root: HTMLElement): void {
  for (const slot of Array.from(root.querySelectorAll<HTMLElement>(".dt-slot"))) {
    if (slot.style.width) continue;
    const inside = Array.from(slot.getElementsByTagName("*")).slice(0, 500);
    if (inside.some((el) => /size/.test(getComputedStyle(el).containerType)))
      slot.style.width = `${CONTAINER_WIDTH}px`;
  }
}

/** Whether an element takes part in the normal flow, so it should fit inside its parent. */
function inFlow(style: CSSStyleDeclaration): boolean {
  return (
    (style.position === "static" || style.position === "relative") &&
    style.display !== "none" &&
    style.float === "none"
  );
}

/** Whether something in the example sticks out of the right side of the box it's in. */
function spills(slot: HTMLElement): boolean {
  for (const el of Array.from(slot.querySelectorAll<HTMLElement>("*")).slice(0, 500)) {
    // Cheap test first; it also counts badges and icons placed over an edge on purpose.
    if (!el.clientWidth || el.scrollWidth <= el.clientWidth + 1) continue;
    if (getComputedStyle(el).overflowX !== "visible") continue;
    const edge = el.getBoundingClientRect().right + 1;
    for (const child of Array.from(el.children)) {
      if (child.getBoundingClientRect().right <= edge) continue;
      const style = getComputedStyle(child);
      if (inFlow(style) && !style.marginRight.startsWith("-") && !style.marginLeft.startsWith("-"))
        return true;
    }
  }
  return false;
}

/**
 * An example is as wide as its content, so a box sized as a share of its parent
 * (max-width: 78%) comes out narrower than what's in it. Give those a parent with a width.
 */
const ROOMIER = [CONTAINER_WIDTH, 480, 640];
const unfixable = new WeakSet<HTMLElement>();
function widenSpills(root: HTMLElement): void {
  for (const slot of Array.from(root.querySelectorAll<HTMLElement>(".dt-slot"))) {
    if (slot.style.width || unfixable.has(slot) || !spills(slot)) continue;
    slot.style.maxWidth = "100%";
    const fits = ROOMIER.some((width) => {
      slot.style.width = `${width}px`;
      return !spills(slot);
    });
    if (fits) continue;
    // It sticks out at any width, so that's how it's built.
    slot.style.width = slot.style.maxWidth = "";
    unfixable.add(slot);
  }
}

/** Whether an element is drawn as a box of its own: rounded, with an edge or a fill. */
function isCard(style: CSSStyleDeclaration): boolean {
  return (
    Number.parseFloat(style.borderTopLeftRadius) > 0 &&
    Number.parseFloat(style.borderBottomLeftRadius) > 0 &&
    (Number.parseFloat(style.borderTopWidth) > 0 ||
      style.boxShadow !== "none" ||
      !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor))
  );
}

/**
 * A component made of several cards, one after the other, leaves the space between them to the
 * page it's in, so on its own they'd touch. Mark those for the frame's default gap (FRAME_STYLE).
 */
function spaceCards(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll("[data-dt-gap]")))
    el.removeAttribute("data-dt-gap");
  for (const slot of Array.from(root.querySelectorAll(".dt-slot, .dt-page-alone .dt-page"))) {
    const cards = Array.from(slot.children)
      .map((el) => ({ el, style: getComputedStyle(el), box: el.getBoundingClientRect() }))
      .filter(({ style, box }) => inFlow(style) && !isEmpty(box));
    // Measured before any is marked, as each mark moves the cards after it.
    const touching = cards.filter(({ style, box }, i) => {
      const above = cards[i - 1];
      return (
        above !== undefined &&
        Math.abs(box.top - above.box.bottom) < 1 &&
        isCard(style) &&
        isCard(above.style)
      );
    });
    for (const { el } of touching) el.setAttribute("data-dt-gap", "");
  }
}

export function startReporting(root: HTMLElement, errors: string[], notes: string[] = []): void {
  let contrastDirty = true;
  let lastContrast: string[] = [];
  let seenContrastVersion = contrastVersion;
  const markContrastDirty = () => {
    contrastDirty = true;
  };
  const report = () => {
    widenContainers(root);
    widenSpills(root);
    spaceCards(root);
    const findings: string[] = [...notes];
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const overlays = overlaysIn(root, viewport);
    // An open dialog or menu renders in a portal on the body, which leaves its slot empty.
    const inPortal = overlays.some(
      ({ box, el }) => !root.contains(el) && box.width >= 1 && box.height >= 1,
    );
    for (const slot of Array.from(document.querySelectorAll<HTMLElement>(".dt-slot, .dt-page"))) {
      const box = slot.getBoundingClientRect();
      if (!inPortal && (slot.childElementCount === 0 || box.height < 1))
        findings.push(
          slot.childElementCount > 0 && deviceName === "desktop"
            ? "Shows nothing at desktop size. Try it at Mobile, or add an example with content."
            : "Renders nothing on its own. Add a story or an example to show it with content.",
        );
    }
    if (contrastDirty || seenContrastVersion !== contrastVersion) {
      lastContrast = contrastProblems(root);
      contrastDirty = false;
      seenContrastVersion = contrastVersion;
    }
    findings.push(...lastContrast);
    const grid = (root.firstElementChild ?? root).getBoundingClientRect();
    // A page shows in a browser-sized window and scrolls inside it; a component frame fits its
    // content, and any menu or dialog it opened.
    const page = Boolean(root.querySelector(".dt-page"));
    let measured: Size;
    let runsIn: Size | undefined;
    if (page) {
      measured = device;
    } else {
      const layout = contentLayout(grid, overlays, viewport);
      root.style.paddingLeft = layout.shiftX > 0 ? `${layout.shiftX}px` : "";
      root.style.paddingTop = layout.shiftY > 0 ? `${layout.shiftY}px` : "";
      measured = stableSize({ width: layout.width, height: layout.height }, viewport);
    }
    const reported =
      !page && deviceName !== "desktop"
        ? { width: device.width, height: measured.height }
        : measured;
    if (!page) runsIn = componentWindow(reported, overlays, viewport);
    parent.postMessage(
      {
        type: "diatomic:frame",
        // The content's own size: the page's would include the frame's current size.
        ...reported,
        // The window to run it in, when that's larger than the part to show.
        ...(runsIn ? { window: runsIn } : {}),
        // The person made this change, so the canvas keeps the frame in view.
        interactive: interactedRecently(),
        findings: [...new Set(findings)],
        errors,
        mode: currentMode(),
        device: currentDevice(),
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
  // Clicking, typing or dragging can open, move or expand content, often after an animation, so
  // measure again right away and once it has settled. Plain text inputs and textareas don't
  // resize the frame just from being clicked or typed in (if one opens a popover, the
  // MutationObserver catches it).
  const isTextField = (target: EventTarget | null): boolean => {
    if (!target || typeof (target as Element).tagName !== "string") return false;
    const el = target as HTMLInputElement;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName !== "INPUT") return false;
    const type = (el.type || "text").toLowerCase();
    return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color"].includes(
      type,
    );
  };
  const interacted = (e: Event) => {
    if (pickEnabled) return;
    if (isTextField(e.target)) {
      if (e.type === "pointerdown") noteInteraction();
      return;
    }
    noteInteraction();
    later();
    window.setTimeout(later, 350);
  };
  for (const type of ["pointerdown", "pointerup", "keydown", "keyup"])
    document.addEventListener(type, interacted, true);
  // Overlays open in a portal on the body, outside the content the ResizeObserver watches.
  new MutationObserver(() => {
    markContrastDirty();
    later();
  }).observe(document.body, { childList: true, subtree: true });
  document.addEventListener("animationend", () => {
    markContrastDirty();
    later();
  });
  startPicking();
  // The canvas's shortcuts also work after a click in the frame, unless the component uses the
  // key itself or the person is typing.
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey) return;
    if (e.metaKey || e.ctrlKey) {
      // The zoom keys zoom the canvas, as they do outside a frame, not the browser page.
      if (!/^[=+-]$/.test(e.key) || parent === window) return;
      e.preventDefault();
      parent.postMessage({ type: "diatomic:key", key: e.key }, "*");
      return;
    }
    if (!["[", "]", "v", "c", "Escape"].includes(e.key)) return;
    const el = e.target as HTMLElement | null;
    if (el?.isContentEditable || isTextField(el) || el?.tagName === "SELECT") return;
    parent.postMessage({ type: "diatomic:key", key: e.key }, "*");
  });
  // A pinch, or Ctrl/Cmd and the wheel, would zoom the whole browser page. It's meant for the
  // canvas, which never sees a wheel event over a frame, so pass it on.
  window.addEventListener(
    "wheel",
    (e) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || parent === window) return;
      e.preventDefault();
      parent.postMessage(
        { type: "diatomic:zoom", deltaY: e.deltaY, x: e.clientX, y: e.clientY },
        "*",
      );
    },
    { passive: false },
  );
  // Double-clicking a frame's content focuses the frame on the canvas, as on its title.
  document.addEventListener("dblclick", () => {
    if (!pickEnabled) parent.postMessage({ type: "diatomic:focus" }, "*");
  });
  window.addEventListener("load", () => {
    markContrastDirty();
    later();
  });
  // Colours that animate (a mode switch, a hover) are checked once they settle.
  document.addEventListener("transitionend", () => {
    markContrastDirty();
    later();
  });
  modeHooks.add(() => {
    markContrastDirty();
    later();
  });
  const setPickMode = installElementPicker();
  // The frame's viewport toggle and pick mode: pages and components respond to parent messages.
  window.addEventListener("message", (e) => {
    const msg = e.data as {
      type?: string;
      device?: DeviceName;
      width?: number;
      height?: number;
      enabled?: boolean;
    } | null;
    if (msg?.type === "diatomic:pick-mode") {
      setPickMode(Boolean(msg.enabled));
      return;
    }
    if (msg?.type !== "diatomic:device" || !msg.width || !msg.height) return;
    setDevice({ width: msg.width, height: msg.height }, msg.device);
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

/** Shared defaults for auto-generated component examples across every framework runtime. */
export const MAX_VALUES = 8;
/** Elements that can't take children: render them bare from the start. */
export const VOID_NAME =
  /(input|textarea|switch|checkbox|radio|slider|separator|progress|avatar|image|img|icon|spinner|skeleton)$/i;
/** Elements with no size of their own: they take their container's width. */
export const FILLS_WIDTH = /(separator|skeleton|progress|slider|aspectratio)$/i;
/** Common overlay/modal component names that should mount open with interactive toggle controls. */
export const OVERLAY_NAME =
  /(Modal|Dialog|Drawer|Sheet|Popover|Dropdown|Tooltip|Toast|Lightbox|Overlay)$/i;
export const OPEN_PROPS = ["open", "isOpen", "visible", "show", "modelValue"] as const;
export const CLOSE_PROPS = [
  "onClose",
  "onOpenChange",
  "onDismiss",
  "onCancel",
  "onHide",
  "onConfirm",
  "onSubmit",
] as const;

/** Detect whether a component should run inside an interactive overlay harness. */
export function detectOverlay(
  name: string,
  props: Record<string, unknown>,
): { openProp: string; initialOpen: boolean } | undefined {
  for (const key of OPEN_PROPS) {
    if (typeof props[key] === "boolean") {
      return { openProp: key, initialOpen: props[key] as boolean };
    }
  }
  if (OVERLAY_NAME.test(name)) {
    return { openProp: "open", initialOpen: true };
  }
  return undefined;
}

/** Supply safe state-updating callbacks for common overlay close/change props. */
export function overlayCallbacks(
  setOpen: (v: boolean) => void,
  existing: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...existing };
  for (const key of ["onClose", "onDismiss", "onCancel", "onHide"] as const) {
    if (typeof out[key] !== "function") out[key] = () => setOpen(false);
  }
  if (typeof out.onOpenChange !== "function") {
    out.onOpenChange = (next: unknown) => setOpen(Boolean(next));
  }
  return out;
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

/** Errors from props that hold the app's data and weren't passed. */
const NEEDS_DATA =
  /of undefined \(reading|undefined or null to object|undefined is not (iterable|an object)|is not iterable/i;

/** What to do when a component needs data. */
export function dataHint(message: string): string | undefined {
  return NEEDS_DATA.test(message)
    ? "This component needs data in its props. Ask your agent to add an example for it (component_data, then component_examples_save)."
    : undefined;
}

/** Why the wrapper didn't load, said as a note on every frame. */
export function previewFailed(reason: string): string {
  return `The frame wrapper didn't load (${reason}), so frames render without the app's providers.`;
}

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

const rgbaCache = new Map<string, [number, number, number, number] | undefined>();
const RGBA_CACHE_LIMIT = 512;

/** Any CSS color (oklch, color-mix, named …) as sRGB plus alpha, via a 1×1 canvas. */
function rgba(color: string): [number, number, number, number] | undefined {
  if (!color || color === "transparent") return undefined;
  if (rgbaCache.has(color)) return rgbaCache.get(color);
  const ctx = context();
  if (!ctx) return undefined;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "#000";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  const result: [number, number, number, number] = [r ?? 0, g ?? 0, b ?? 0, (a ?? 0) / 255];
  if (rgbaCache.size >= RGBA_CACHE_LIMIT) rgbaCache.clear();
  rgbaCache.set(color, result);
  return result;
}

function luminance([r, g, b]: [number, number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function backgroundOf(
  el: Element | null,
  bgCache?: Map<Element, [number, number, number, number]>,
): [number, number, number, number] {
  if (el && bgCache?.has(el)) return bgCache.get(el) as [number, number, number, number];
  // See-through backgrounds (bg-input/30) are blended over what's behind them.
  const layers: [number, number, number, number][] = [];
  let base: [number, number, number, number] | undefined;
  for (let node = el; node; node = node.parentElement) {
    if (bgCache?.has(node)) {
      base = bgCache.get(node);
      break;
    }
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
  if (el && bgCache) bgCache.set(el, out);
  return out;
}

/** Minimum text contrast: WCAG 2.2 AA, or stricter when the workspace's rule sets say so. */
const need = { text: 4.5, large: 3 };
let contrastVersion = 0;

/** Use the workspace's thresholds; they can only be stricter than WCAG AA. */
export function setContrast(contrast?: { text?: number; large?: number }): void {
  if (typeof contrast?.text === "number" && contrast.text >= 4.5) {
    need.text = Math.min(contrast.text, 21);
    contrastVersion++;
  }
  if (typeof contrast?.large === "number" && contrast.large >= 3) {
    need.large = Math.min(contrast.large, 21);
    contrastVersion++;
  }
}

/** Text below the contrast minimum: 4.5:1, or 3:1 for large text, unless rule sets raise it. */
export function contrastProblems(root: HTMLElement): string[] {
  const out: string[] = [];
  const bgCache = new Map<Element, [number, number, number, number]>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || !node.textContent?.trim() || el.closest(".dt-error, .dt-pick-ui, figcaption"))
      continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || Number(style.opacity) === 0) continue;
    if (el.closest("[disabled], [aria-disabled='true']")) continue;
    const fg = rgba(style.color);
    if (!fg) continue;
    const bg = backgroundOf(el, bgCache);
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

// ---- Element picker (ALL-181) -------------------------------------------------------------

export interface PickedElement {
  tag: string;
  component?: string;
  label?: string;
  selector: string;
  variant?: string;
  html: string;
  styles: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
  source?: { fileName: string; lineNumber?: number; columnNumber?: number };
}

let pickEnabled = false;

interface FiberLike {
  type?: { displayName?: string; name?: string } | string;
  _debugOwner?: FiberLike | null;
  _debugSource?: { fileName?: string; lineNumber?: number; columnNumber?: number };
  return?: FiberLike | null;
}

function reactMetadata(el: Element): {
  component?: string;
  source?: { fileName: string; lineNumber?: number; columnNumber?: number };
} {
  const key = Object.keys(el).find(
    (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
  );
  if (!key) return {};
  let fiber = (el as unknown as Record<string, unknown>)[key] as FiberLike | null | undefined;
  let component: string | undefined;
  let source: { fileName: string; lineNumber?: number; columnNumber?: number } | undefined;
  for (let steps = 0; fiber && steps < 18; steps++, fiber = fiber.return ?? fiber._debugOwner) {
    if (!source && fiber._debugSource?.fileName) {
      source = {
        fileName: fiber._debugSource.fileName,
        ...(typeof fiber._debugSource.lineNumber === "number"
          ? { lineNumber: fiber._debugSource.lineNumber }
          : {}),
        ...(typeof fiber._debugSource.columnNumber === "number"
          ? { columnNumber: fiber._debugSource.columnNumber }
          : {}),
      };
    }
    if (!component && fiber.type && typeof fiber.type !== "string") {
      const name = fiber.type.displayName || fiber.type.name;
      if (name && !name.startsWith("_") && name !== "Anonymous") component = name;
    }
    if (component && source) break;
  }
  return {
    ...(component ? { component } : {}),
    ...(source ? { source } : {}),
  };
}

function cssSelectorFor(el: Element): string {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur.nodeType === 1 && parts.length < 4; ) {
    const tag = cur.tagName.toLowerCase();
    if (tag === "html" || tag === "body" || cur.id === "root") break;
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const testId = cur.getAttribute("data-testid");
    if (testId) {
      parts.unshift(`${tag}[data-testid="${CSS.escape(testId)}"]`);
      break;
    }
    let seg = tag;
    const cls =
      typeof cur.className === "string"
        ? cur.className
            .trim()
            .split(/\s+/)
            .filter((c) => c && !c.startsWith("dt-") && c.length <= 28)
            .slice(0, 2)
        : [];
    if (cls.length) seg += cls.map((c) => `.${CSS.escape(c)}`).join("");
    const parent: HTMLElement | null = cur.parentElement;
    if (parent) {
      const tagUpper = cur.tagName;
      const sameTag = Array.from(parent.children).filter((c) => c.tagName === tagUpper);
      if (sameTag.length > 1) seg += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
    }
    parts.unshift(seg);
    cur = parent;
  }
  return parts.join(" > ") || el.tagName.toLowerCase();
}

export function describePickedElement(el: Element): PickedElement {
  const tag = el.tagName.toLowerCase();
  const meta = reactMetadata(el);
  const component =
    meta.component ||
    el.getAttribute("data-component") ||
    el.closest("[data-component]")?.getAttribute("data-component") ||
    undefined;
  const rawLabel =
    el.getAttribute("aria-label") ||
    el.getAttribute("placeholder") ||
    el.getAttribute("alt") ||
    el.getAttribute("title") ||
    el.textContent?.replace(/\s+/g, " ").trim() ||
    "";
  const label = rawLabel ? rawLabel.slice(0, 60) : undefined;
  const variant =
    el.closest("figure")?.querySelector("figcaption")?.textContent?.trim() || undefined;
  const cs = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const html = el.outerHTML.replace(/\s+/g, " ").trim().slice(0, 240);
  return {
    tag,
    ...(component ? { component } : {}),
    ...(label ? { label } : {}),
    selector: cssSelectorFor(el),
    ...(variant ? { variant } : {}),
    html,
    styles: {
      display: cs.display,
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      padding: cs.padding,
      borderRadius: cs.borderRadius,
    },
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    ...(meta.source ? { source: meta.source } : {}),
  };
}

function installElementPicker(): (enabled: boolean) => void {
  let box: HTMLDivElement | null = null;
  let tagEl: HTMLDivElement | null = null;
  let hovered: Element | null = null;

  const ensureOverlay = () => {
    if (box) return;
    box = document.createElement("div");
    box.className = "dt-pick-ui";
    box.style.cssText =
      "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #9b6bff;background:rgba(155,107,255,0.14);border-radius:3px;display:none;box-sizing:border-box;";
    tagEl = document.createElement("div");
    tagEl.className = "dt-pick-ui";
    tagEl.style.cssText =
      "position:fixed;pointer-events:none;z-index:2147483647;background:#16161f;color:#ecebf2;border:1px solid rgba(155,107,255,0.6);border-radius:4px;padding:2px 6px;font:11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;display:none;box-shadow:0 4px 12px rgba(0,0,0,0.35);";
    document.body.append(box, tagEl);
  };

  const hide = () => {
    hovered = null;
    if (box) box.style.display = "none";
    if (tagEl) tagEl.style.display = "none";
  };

  const pickableAt = (x: number, y: number): Element | null => {
    const el = document.elementFromPoint(x, y);
    if (!el || el.closest(".dt-pick-ui") || el.tagName === "HTML" || el.tagName === "BODY") {
      return null;
    }
    if (el.id === "root" || el.classList.contains("dt-grid")) return null;
    return el;
  };

  const onMove = (e: PointerEvent) => {
    if (!pickEnabled) return;
    const el = pickableAt(e.clientX, e.clientY);
    if (!el) {
      hide();
      return;
    }
    hovered = el;
    ensureOverlay();
    const r = el.getBoundingClientRect();
    if (box) {
      box.style.display = "block";
      box.style.left = `${r.left}px`;
      box.style.top = `${r.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
    }
    if (tagEl) {
      const meta = reactMetadata(el);
      const text =
        el.getAttribute("aria-label") || el.textContent?.replace(/\s+/g, " ").trim().slice(0, 24);
      const head = meta.component
        ? `${meta.component} <${el.tagName.toLowerCase()}>`
        : `<${el.tagName.toLowerCase()}>`;
      tagEl.textContent = text ? `${head} "${text}"` : head;
      tagEl.style.display = "block";
      tagEl.style.left = `${Math.max(4, Math.min(window.innerWidth - 180, r.left))}px`;
      tagEl.style.top = `${r.top >= 24 ? r.top - 22 : r.bottom + 4}px`;
    }
  };

  const onClick = (e: MouseEvent) => {
    if (!pickEnabled) return;
    const el = pickableAt(e.clientX, e.clientY) ?? hovered;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    parent.postMessage({ type: "diatomic:picked", element: describePickedElement(el) }, "*");
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!pickEnabled) return;
    if (pickableAt(e.clientX, e.clientY)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (pickEnabled && e.key === "Escape") {
      e.preventDefault();
      parent.postMessage({ type: "diatomic:pick-cancel" }, "*");
    }
  };

  return (enabled: boolean) => {
    if (pickEnabled === enabled) return;
    pickEnabled = enabled;
    document.documentElement.style.cursor = enabled ? "crosshair" : "";
    if (enabled) {
      document.addEventListener("pointermove", onMove, true);
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("click", onClick, true);
      document.addEventListener("keydown", onKeyDown, true);
    } else {
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKeyDown, true);
      hide();
    }
  };
}
