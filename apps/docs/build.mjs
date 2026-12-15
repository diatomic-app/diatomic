// Builds dist/: every page in pages/ wrapped in the shared layout, plus public/.
// Pages are plain HTML fragments, so the docs need no dependencies.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { markdown } from "./markdown.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");

// Order here is the order in the sidebar.
export const pages = [
  { slug: "", file: "index.html", title: "Get started" },
  { slug: "cli", file: "cli.html", title: "CLI" },
  { slug: "mcp", file: "mcp.html", title: "MCP setup" },
  { slug: "preview", file: "preview.html", title: "Live preview" },
  { slug: "import", file: "import.html", title: "Your design system" },
  { slug: "tools", file: "tools.html", title: "Tools" },
  { slug: "stability", file: "stability.html", title: "Stability" },
  { slug: "changelog", file: "changelog", title: "Changelog" },
];

// The released version, from the CLI package, shown in the sidebar and on Get started.
const { version } = JSON.parse(
  readFileSync(join(here, "..", "..", "packages", "cli", "package.json"), "utf8"),
);
const layout = readFileSync(join(here, "layout.html"), "utf8");

// The changelog page: Lukundu's own notes per release, written in changelog.md.
function changelog() {
  return `<h1>Changelog</h1>
<p class="lede">What changed in each release of Diatomic, and why. The latest is v${version}.</p>
<div class="changelog">
${markdown(readFileSync(join(here, "changelog.md"), "utf8"))}
</div>`;
}

function nav(current) {
  return pages
    .map((p) => {
      const href = `/${p.slug}`;
      const here = p.slug === current ? ' aria-current="page"' : "";
      return `<li><a href="${href}"${here}>${p.title}</a></li>`;
    })
    .join("\n          ");
}

function render(page, body) {
  const title = page.slug ? `${page.title} · Diatomic docs` : "Diatomic docs";
  return layout
    .replaceAll("{{title}}", title)
    .replace("{{nav}}", nav(page.slug))
    .replace("{{body}}", body.trim())
    .replaceAll("{{version}}", version);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(here, "public"), out, { recursive: true });
for (const page of pages) {
  const body =
    page.slug === "changelog" ? changelog() : readFileSync(join(here, "pages", page.file), "utf8");
  const target = page.slug ? join(out, `${page.slug}.html`) : join(out, "index.html");
  writeFileSync(target, render(page, body));
}
writeFileSync(
  join(out, "404.html"),
  render(
    { slug: "404", title: "Not found" },
    '<h1>Page not found</h1><p>That page isn\'t in the docs. Try <a href="/">Get started</a>.</p>',
  ),
);
console.log(`docs built to ${out} (${pages.length} pages, v${version})`);
