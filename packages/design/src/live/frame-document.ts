import type { ComponentBundle } from "./bundle.js";

/**
 * Set up before the component's script. A sandboxed frame has no origin, so reading
 * localStorage, sessionStorage or cookies throws there: components that remember a theme or an
 * open sidebar get storage that lasts as long as the frame. frame-core reads the mode to start
 * in from there, so a dark frame never flashes light.
 */
const PRELUDE = String.raw`(() => {
  const mode = document.documentElement.dataset.start === "dark" ? "dark" : "light";
  for (const key of ["localStorage", "sessionStorage"]) {
    try { window[key].getItem("x"); continue; } catch {}
    const items = new Map();
    Object.defineProperty(window, key, { configurable: true, value: {
      getItem: (k) => items.has(String(k)) ? items.get(String(k)) : String(k).startsWith("dt-frame-mode") ? mode : null,
      setItem: (k, v) => void items.set(String(k), String(v)),
      removeItem: (k) => void items.delete(String(k)),
      clear: () => items.clear(),
      key: (i) => [...items.keys()][i] ?? null,
      get length() { return items.size; },
    } });
  }
  try { void document.cookie; } catch {
    let jar = "";
    Object.defineProperty(document, "cookie", { configurable: true, get: () => jar, set: (v) => { jar = String(v).split(";")[0]; } });
  }
  // The preview shows the component: links and forms in it go nowhere.
  addEventListener("click", (e) => { if (e.target.closest?.("a[href]")) e.preventDefault(); });
  addEventListener("submit", (e) => e.preventDefault());
})();`;

// Everything is inline, and nothing may be fetched: the component is the project's own code, but
// its packages aren't, and a preview has no reason to reach the network.
const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";

/**
 * A component's bundle as one HTML page that loads nothing. It reports its size, findings and
 * errors to its parent the way live frames do (frame-core). It starts in light mode, or in dark
 * with `data-start="dark"` on its <html>.
 */
export function frameDocument(bundle: ComponentBundle): string {
  // Neither can close its own element early, and "<!--" can't change how the script is read.
  const js = bundle.js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
  const css = bundle.css.replace(/<\/(style)/gi, "<\\/$1");
  const page = bundle.route !== undefined;
  // A component takes the width it's given, so its variants wrap instead of being cut off.
  const fit = page
    ? ""
    : "html .dt-grid{width:100%;max-width:100%;padding:16px}.dt-example:only-child,.dt-example:only-child>.dt-slot{width:100%}";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${CSP}"><script>${PRELUDE}</script><style>${css}${fit}</style></head><body${page ? ' class="dt-page-body dt-page-alone"' : ""}><div id="root"></div><script>${js}</script></body></html>`;
}
