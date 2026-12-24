# Diatomic

Diatomic lets you and Claude design with the components your project already has. It renders your
real components and pages in a live browser preview while Claude edits them, checks them for
accessibility, and keeps spacing, type and brand rules consistent.

## What you can ask

- "Make the primary button feel more premium, and show me in Diatomic."
- "Check my card component for accessibility and fix what's wrong."
- "Work out brand guidelines from this project's current design."
- "Give me a spacing scale on a 4px base and a type scale at a 1.25 ratio."
- "Export my theme as DTCG tokens and CSS variables."

## What you need

- Claude Code, or a Cowork session that runs on your computer. The tools run locally, so they
  don't work in chat on claude.ai.
- Node.js 22 or newer, with `npx`.
- A project to design in. React, Vue and Svelte components render live. No account or API key is
  needed.

## What's inside

- **Design skill** (`/diatomic:design`): how Claude uses the preview, your components and your tokens.
- **Brand guidelines skill** (`/diatomic:brand-guidelines`): reads or works out your brand rules and
  applies them.
- **Diatomic MCP server**: the design tools, run on your computer.

## What it runs, reads, writes and sends

- **Runs:** `npx` downloads the exact version of
  [`@diatomic-app/cli`](https://www.npmjs.com/package/@diatomic-app/cli) named in `.mcp.json`, and
  its dependencies, from the npm registry and starts it. The live preview is a web server at
  `127.0.0.1:4800`, reachable only from your computer. It runs your project's own components and
  the plugins in its Vite config, so use it with projects you trust.
- **Reads:** the source, styles and docs of the project you have open, and any brand guideline
  file you ask it to study. It uses `pdftotext` for PDFs if you have it.
- **Writes:** its own `diatomic/` folder in your project (theme, components, examples, comments and
  brand rules) and a build cache in your system's temporary folder. Claude edits your source files with its own tools and permissions.
- **Sends:** nothing to Diatomic. There is no telemetry. Tool results go to Claude, as with any MCP
  server. It fetches a web page only when you ask it to study brand guidelines at a public URL.
  Your components can make their own network requests when they render, as they do in your app.

See the [privacy policy](https://diatomic.app/privacy), the [documentation](https://doc.diatomic.app)
and [support](https://diatomic.app/support).

## License

MIT
