// Builds dist/, the folder Workers static assets serves: public/ plus p5.js from the pinned npm
// package (its integrity is checked by the lockfile), so the site is static files only and
// browsers never contact a third party.
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
// The package (pnpm links it into node_modules); its exports hide package.json from resolve.
const p5 = join(here, "node_modules", "p5");

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "vendor"), { recursive: true });
cpSync(join(here, "public"), out, { recursive: true });
cpSync(join(p5, "lib", "p5.min.js"), join(out, "vendor", "p5.min.js"));

// p5 loads its messages from ./<navigator.language>.json at startup. Serve the languages it
// ships; _redirects maps regional codes (en-GB) onto them.
for (const lang of readdirSync(join(p5, "translations"), { withFileTypes: true })) {
  const file = join(p5, "translations", lang.name, "extracted.json");
  if (lang.isDirectory() && existsSync(file)) cpSync(file, join(out, `${lang.name}.json`));
}
// Checksums for the installers, so people can check a script before they run it.
for (const name of ["install.sh", "install.ps1"]) {
  const hash = createHash("sha256")
    .update(readFileSync(join(out, name)))
    .digest("hex");
  writeFileSync(join(out, `${name}.sha256`), `${hash}  ${name}\n`);
}
console.log("site built to", out);
