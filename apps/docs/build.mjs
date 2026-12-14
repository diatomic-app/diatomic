// Builds dist/: every page in pages/ wrapped in the shared layout, plus public/.
// Pages are plain HTML fragments, so the docs need no dependencies.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
];

const layout = readFileSync(join(here, "layout.html"), "utf8");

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
    .replace("{{body}}", body.trim());
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(here, "public"), out, { recursive: true });
for (const page of pages) {
  const body = readFileSync(join(here, "pages", page.file), "utf8");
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
console.log(`docs built to ${out} (${pages.length} pages)`);
