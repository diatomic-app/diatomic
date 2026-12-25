// Builds dist/, the folder Workers static assets serves: public/ plus p5.js from the pinned npm
// package (its integrity is checked by the lockfile), so the site is static files only and
// browsers never contact a third party. The npm download count is also baked in at build time.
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

async function fetchNpmMonthlyDownloads(pkg) {
  if (process.env.DIATOMIC_SITE_OFFLINE === "1") return null;
  try {
    const res = await fetch(`https://api.npmjs.org/downloads/point/last-month/${pkg}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      console.warn(`npm downloads fetch failed (${res.status}); omitting pill.`);
      return null;
    }
    const data = await res.json();
    if (
      typeof data?.downloads === "number" &&
      Number.isFinite(data.downloads) &&
      data.downloads > 0
    ) {
      return data.downloads;
    }
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`npm downloads fetch failed (${message}); omitting pill.`);
    return null;
  }
}

function formatCompactCount(count) {
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  })
    .format(count)
    .toLowerCase();
}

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
// The released version, from the CLI package, so the home page always shows what npm serves.
const { version } = JSON.parse(
  readFileSync(join(here, "..", "..", "packages", "cli", "package.json"), "utf8"),
);
const downloads = await fetchNpmMonthlyDownloads("@diatomic-app/cli");
const npmDownloadsPill =
  downloads === null
    ? ""
    : `<a class="version downloads" href="https://www.npmjs.com/package/@diatomic-app/cli" title="${new Intl.NumberFormat("en-US").format(downloads)} npm downloads in the last 30 days">${formatCompactCount(downloads)} downloads/mo</a>`;
for (const name of readdirSync(out)) {
  if (!name.endsWith(".html")) continue;
  const file = join(out, name);
  writeFileSync(
    file,
    readFileSync(file, "utf8")
      .replaceAll("{{version}}", version)
      .replaceAll("{{npmDownloadsPill}}", npmDownloadsPill),
  );
}
console.log(
  `site built to ${out} (v${version}${downloads === null ? "" : `, ${downloads} downloads/mo`})`,
);
