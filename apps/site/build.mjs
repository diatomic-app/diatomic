// Copies public/ into dist/ and vendors p5.js next to it, so the page loads no third-party scripts.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
const p5Dir = join(here, "node_modules", "p5");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(here, "public"), out, { recursive: true });
cpSync(join(p5Dir, "lib", "p5.min.js"), join(out, "vendor", "p5.min.js"));
// p5 fetches its error-message strings from ./<browser language>.json, then from a CDN.
// Serve the English ones locally so common browsers never reach the CDN; _headers blocks the rest.
const en = join(p5Dir, "translations", "en", "extracted.json");
for (const lang of ["en", "en-US", "en-GB", "en-CA", "en-AU"]) {
  cpSync(en, join(out, `${lang}.json`));
}
console.log("site built to", out);
