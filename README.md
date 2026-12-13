# Diatomic

[diatomic.app](https://diatomic.app)

**A design harness.** Describe a UI idea, by text or (later) voice, and Diatomic renders it from a rule-based design system, checks it for accessibility problems, pins those problems to the canvas, and exports the result as a design library.

Diatomic is to design what a coding agent harness is to code.

**Why "Diatomic"?** A diatomic molecule is a pair of atoms. Here that pair is you and the agent, designing together. Atoms are also the smallest unit in atomic design, and that's where every Diatomic design starts.

> **Status: pre-alpha.** Nothing is published yet. APIs will change. See [CHANGELOG.md](CHANGELOG.md).

## Try it

Diatomic is a terminal chat with Claude that can design components, check them for accessibility, and show every variant and state live in your browser. It can also read, write and edit files and run commands.

You need Node.js 22 or newer, pnpm 10 (`corepack enable`), and Anthropic credentials.

```sh
git clone https://github.com/diatomic-app/diatomic.git
cd diatomic
pnpm install && pnpm build

alias diatomic="node $PWD/packages/cli/dist/main.js"

cd ~/some/project
diatomic                      # first run asks for an Anthropic API key, then chats here
diatomic "what does this project do?"     # one prompt, then exit
```

Once it's on npm, installing will be one command: `npm install -g @diatomic-app/cli`, or `npx @diatomic-app/cli` without installing.

On first run Diatomic walks you through creating an Anthropic API key and saves it so only your user account can read it (`diatomic logout` removes it). An `ANTHROPIC_API_KEY` in the environment, or an `ant auth login` profile, works too.

Diatomic asks before it writes a file or runs a command; answer `y`, `n`, or `a` to allow that tool for the rest of the session. `--yolo` skips the questions. File tools stay inside the folder you start in unless you pass `--allow-outside-cwd`. While the agent works, type to steer it; Ctrl+C stops the current step. `diatomic --help` shows the basics, and `diatomic --help-all` every option, including `--model` and `--effort`.

It uses Claude Opus 5.5 at high effort by default, which is billed to your Anthropic account. Every run prints its token count.

### See your components in the browser

```sh
cd ~/some/project
diatomic preview              # pulls the project's tokens and components into diatomic/ and opens the gallery
diatomic import               # pull them again after the project changes
```

The first run scans the project for its design system. It reads design tokens from CSS variables (including Tailwind v4 `@theme` and shadcn/ui-style `--primary: 222 47% 11%`), `tailwind.config.*` colors, SCSS variables and DTCG `*.tokens.json` files, and turns them into the theme: brand color, spacing unit, type size and ratio, radius and font. It finds React, Vue and Svelte components and their variant props (TypeScript unions and `cva` variants), and previews the buttons, inputs, cards and badges among them, with the project's variant names shown next to each. Other components are listed so the agent can pick them up. The scan only reads files; it never runs project code. When it finds nothing, you get a default theme and starter components instead. `diatomic import` keeps specs you or the agent wrote by hand unless you pass `--overwrite`.

The preview at http://127.0.0.1:4800 works like a design tool. The sidebar has **Library** (the theme's colors, spacing and type, with token exports), **Components** (a layer list; click one to zoom to it), **Comments** and **Layout**. On the right, the inspector gives fine control: with a frame selected, its text, variants, states and motion (duration, easing, press scale, hover lift); with nothing selected, the theme (brand color, grid, type, radius, font and motion). Edits save to `diatomic/` straight away, and the agent can make the same changes with `component_save` and `theme_set`. **Export** in the header downloads design tokens (DTCG JSON), CSS variables and component CSS. The canvas shows one frame per component with a live, clickable instance of every variant, so hover, focus and press work for real, with motion. Open a frame's ⋯ menu or right-click it to show every state side by side (hover, focus, pressed, disabled, error) when you want to refine one. Numbered pins mark anything that fails an accessibility check: text contrast, UI contrast, focus ring, 24×24 target size and accessible names. Scroll to pan, ⌘/Ctrl + scroll to zoom, and drag a frame by its name to move it; positions save to `diatomic/layout.json`. Press C, or use the Comment tool, and click a frame to pin a comment; comments save to `diatomic/comments.json`, and the agent can read, answer and resolve them. The page updates by itself whenever a file in `diatomic/` changes, whether you edit it, Claude Code edits it, or Diatomic's agent does, and keeps your view and selection.

Components are JSON specs in `diatomic/components/`, and the theme (seed color, spacing unit, type scale, radius, font) is in `diatomic/theme.json`. The model writes specs, never raw colors or pixel values, and the renderer turns them into UI. The gallery links to the exports: `tokens.json` (DTCG design tokens), `tokens.css` (CSS variables) and `components.css`.

When you chat with `diatomic` in a folder that has a `diatomic/` workspace, the preview starts with it; otherwise it starts the first time the agent saves a component. `--no-preview`, `--no-open` and `--preview-port` change that.

### Use Diatomic's tools from Claude Code

`diatomic mcp` serves Diatomic's tools over MCP (stdio), so Claude Code and other MCP clients can call them. It needs no Anthropic credentials, since the client brings its own model. After building:

```sh
claude mcp add diatomic -- node /path/to/diatomic/packages/cli/dist/main.js mcp
claude mcp list               # diatomic should show "Connected"
```

Codex works the same way: `codex mcp add diatomic -- node /path/to/diatomic/packages/cli/dist/main.js mcp`.

For remote clients, `diatomic mcp --http` serves the design tools over MCP's Streamable HTTP transport at `/mcp` (default port 3333, `GET /healthz` for health checks). File and shell tools are never served over HTTP. Every tool carries the `title`, `readOnlyHint`, `destructiveHint` and `openWorldHint` annotations that Claude's and OpenAI's app directories require.

Then ask Claude Code something like "make a danger button with diatomic and check it for accessibility". By default only the design tools are served: `design_scale`, `component_render`, `component_check` and `design_export`, plus `project_scan`, `project_import`, `component_list`, `component_save`, `comments_list`, `comment_reply` and `theme_set`, which work on the `diatomic/` folder of the directory you started in and open the live preview when something is saved (`--no-preview` turns that off). Over HTTP, only the first four are served. Add `--with-file-tools` to also serve `read`, `write`, `edit` and `bash`, which Claude Code doesn't need because it has its own.

## Core idea

The model picks from a vocabulary, and the engine guarantees the result. The model writes specs ("primary button, medium, with icon"), never raw values like hex codes or pixel padding. A deterministic renderer turns specs into UI.

1. **Rules** are generators, not values: seed color → color roles, base unit → spacing scale, ratio → type scale.
2. **Primitives** (box, text, icon, surface) are limited to tokens.
3. **Components** are described as anatomy: parts, variants, states, constraints and accessibility needs.
4. **Patterns** (forms, cards, empty states, navigation) compose components.

## What's in the harness

- **Context:** the rule system and component specs.
- **Tools:** write a spec, render it, screenshot it, adjust parameters.
- **Verification:** an accessibility validator (4.5:1 text contrast, 3:1 UI contrast, 24×24 targets, focus states, labels) plus a visual check.
- **Human in the loop:** prompts and click-to-comment pinned to elements.
- **Output:** tokens as DTCG JSON, components as React and CSS, and a docs page.
- **MCP server:** so coding agents can use the same tools.

## Repository layout

This is a pnpm monorepo with three packages under `packages/`, published under the `@diatomic-app` npm scope and always released together at one version:

| Package | Purpose |
| --- | --- |
| `packages/design` | Design rules (color roles, spacing and type scales), project import, accessibility checks, exports and the live browser preview |
| `packages/agent` | Agent loop, the Anthropic provider and tools |
| `packages/cli` | The `diatomic` command, including its MCP server. This is the one people install |

`apps/site` is the diatomic.app landing page.

### Releasing

`node scripts/versions.mjs set 0.4.0` sets every package to one version, and CI fails if they ever disagree. Pushing a `v0.4.0` tag publishes all of them from GitHub Actions with npm provenance (needs the `NPM_TOKEN` secret). `pnpm release` does the same from a laptop.

## Open source, and what isn't here

Diatomic's harness is free and MIT-licensed. Any future hosted or paid service will live in a separate repository and will not change the license of the code here. See [docs/open-core.md](docs/open-core.md) for where the line is.

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. **Open an issue before you open a pull request.** By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems as described in [SECURITY.md](SECURITY.md).

## Credits

Diatomic's agent loop is adapted from [pi](https://github.com/badlogic/pi-mono) by Mario Zechner, used under the MIT license. Its copyright notice is in [packages/agent/NOTICE](packages/agent/NOTICE). Thank you, pi.

## License

[MIT](LICENSE)
