# Diatomic

[diatomic.app](https://diatomic.app)

**Prototype and check UI with your own agent, on your real components.** Diatomic renders your project's own components and pages from source, live in your browser, without building or running the whole app. You and your coding agent (Claude Code, Codex, OpenCode, Gemini CLI, Pi or any MCP client) explore, tweak and check them while you're still deciding, instead of waiting for the app to build or redrawing it in a design tool. Diatomic flags accessibility problems on the canvas and exports tokens when you want to hand off.

Diatomic is to design what a coding agent harness is to code.

**Why "Diatomic"?** A diatomic molecule is a pair of atoms. Here that pair is you and the agent, designing together. Atoms are also the smallest unit in atomic design, and that's where every Diatomic design starts.

> **Status: alpha.** On npm as `@diatomic-app/cli`. APIs will change. See [CHANGELOG.md](CHANGELOG.md).

## Try it

You need Node.js 22 or newer and an app whose dependencies are installed. In your app's folder:

```sh
npx @diatomic-app/cli setup     # connects Diatomic to your coding agents here
npx @diatomic-app/cli doctor    # checks this project can render, and says how to fix what can't
npx @diatomic-app/cli preview   # opens the live preview on the component you changed last
```

`setup` finds the agents on your PATH (or name one: `setup claude`, `setup codex`, `setup opencode`, `setup gemini`, `setup antigravity`, `setup pi`, `setup all`) and adds Diatomic to that agent's project config: `.mcp.json` for Claude Code, `.codex/config.toml` for Codex, `opencode.json` for OpenCode, `.gemini/settings.json` for Gemini CLI, `.agents/mcp_config.json` for Antigravity and `.pi/mcp.json` for Pi. It also adds skills that say how to use Diatomic, in `.claude/skills/` for Claude Code and `.agents/skills/` for the others. It merges into files that are already there, and the skills are yours to change. Codex, Gemini CLI and Pi only load project files in folders you've trusted. Then start your agent in the same folder and ask, for example, "make the primary button feel more premium and show me in Diatomic". Your agent brings its own model, so Diatomic needs no API key.

To install it instead of using npx: `npm install -g @diatomic-app/cli`, then `diatomic setup`.

### Diatomic's own chat (optional)

`diatomic` on its own is a terminal chat with Claude that has the same tools, plus reading, writing and editing files and running commands. It needs Anthropic credentials: on first run it walks you through creating an API key and saves it so only your user account can read it (`diatomic logout` removes it). An `ANTHROPIC_API_KEY` in the environment, or an `ant auth login` profile, works too. It uses Claude Opus 5.5 at high effort by default, billed to your Anthropic account, and every run prints its token count.

Diatomic asks before it writes a file or runs a command; answer `y`, `n`, or `a` to allow that tool for the rest of the session. `--yolo` skips the questions. File tools stay inside the folder you start in unless you pass `--allow-outside-cwd`. While the agent works, type to steer it; Ctrl+C stops the current step. `diatomic --help` shows the basics, and `diatomic --help-all` every option, including `--model` and `--effort`.

### From a clone

```sh
git clone https://github.com/diatomic-app/diatomic.git
cd diatomic
pnpm install && pnpm build
alias diatomic="node $PWD/packages/cli/dist/main.js"
```

`diatomic setup` run from a clone points your agent at the clone's build instead of npm.

### See your components in the browser

```sh
cd ~/some/project
diatomic preview              # renders the project's own components and opens the canvas
diatomic import               # pull the project's design tokens into diatomic/ again
```

The preview renders your **real components from source**, with your project's own CSS, so what you see is what ships. Diatomic finds each React, Vue, Svelte, Solid or Preact component file and serves it with Vite, using your project's own framework, your global stylesheet (for example `app/globals.css`) and your project's own PostCSS setup, so Tailwind works as it does in your app. Path aliases come from your `tsconfig.json`, and `next/link`, `next/image` and `next/navigation` work in isolation. Each component gets a frame on the canvas, showing it in each of its variants (read from `cva` variants and TypeScript unions in the source). When a component has Storybook stories next to it (`button.stories.tsx`), the frame shows those instead. A component that throws shows its error in its frame and nothing else breaks. Frames update in place, keeping their state, when you, Claude Code or Diatomic's agent edit the source.

While the agent changes a component, its frame lights up in the agent's colour and the header says what it's editing; a frame whose source changes for any other reason flashes "Updated". Your pages render too, whole and at desktop width, under **Pages** in the sidebar (Next.js `app/` and `pages/` routes, or a `routes/` folder). Pages that fetch data on the server or need a router show their error instead. Before it builds, the agent calls `project_context` to list those pages and your docs (README, `docs/`, design and contributing guides, MDX), and reads the closest ones, so new work reuses your components and patterns and follows your rules.

Frames run in a sandbox with your app's background, and each one checks its text contrast against WCAG 2.2 AA after it renders. Components that need content to show anything (a Dialog, a Card with no parts) say so; give them a story.

Components that need your app's providers (a theme, a router, a data client) get them from `diatomic/preview.tsx`, a component that wraps every frame:

```tsx
// diatomic/preview.tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@/lib/theme";

const client = new QueryClient();
export default function Preview({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter>{children}</MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
```

A frame that fails for want of a provider says so, and your agent can write this file from your app's entry. Leave out providers that add layout, such as a sidebar shell, since they wrap every frame. With TanStack Router, render `RouterProvider` with `createMemoryHistory()` and a root route whose component returns `children`. TanStack Router file routes render as pages from their `Route`'s component. Without one, a Storybook setup's `.storybook/preview` decorators are used. React only for now. The CSS plugins in your `vite.config` (such as Tailwind's `@tailwindcss/vite`) and its aliases are used too.

This means the preview runs your project's code: Vite compiles your source, your PostCSS plugins run in Node, and your components run in the browser. Frames load from their own local port, apart from the preview page. Vite's cache goes in your temp folder, not your project. Install the project's dependencies first. Live rendering covers React (with Next.js pages), Vue 3 (with Nuxt pages), Svelte 5 (with SvelteKit pages), Solid 1 and Preact. A project renders one JSX framework: the one most of its components use.

`diatomic import` reads design tokens from CSS variables (including Tailwind v4 `@theme` and shadcn/ui-style `--primary: 222 47% 11%`), `tailwind.config.*` colors, SCSS variables and DTCG `*.tokens.json` files, and saves them as the workspace theme in `diatomic/theme.json`. Components you design in Diatomic use it, so they match your project. In a folder with no components or tokens, you get a default theme and a few starter components to design from.

The canvas starts on the component or page you changed most recently, not all of them at once: `diatomic preview src/components/button.tsx` (or a component's name) starts on that one instead. Click a component or page in the sidebar to add it, and any frame you or your agent edit opens by itself. **Show all frames** in Layout shows everything; **Hide frame** in a frame's menu takes one away.

The preview at http://127.0.0.1:4800 works like a design tool. The sidebar has **Library** (your project's colors, with their token names), **Components** (a layer list: your project's components first, then ones designed in Diatomic; click one to zoom to it), **Comments** and **Layout**. Select a frame to see its source file, variants and checks in the Component panel; the icons on the right switch between that and the chat with your agent. Scroll to pan, ⌘/Ctrl + scroll to zoom, and drag a frame by its name to move it; positions save to `diatomic/layout.json`. Press V, or right-click, to select a component inside a frame, then comment on it or ask your agent about it. Press C, or use the Comment tool, and click a frame to pin a comment; **Send to AI** starts a new chat with it; comments save to `diatomic/comments.json`, and the agent can read, answer and resolve them.

Components designed in Diatomic itself are JSON specs in `diatomic/components/`, rendered from the theme. The model writes specs, never raw colors or pixel values, and the renderer turns them into UI, with every variant and state checked for accessibility. **Export** in the header downloads their design tokens (DTCG JSON), CSS variables and component CSS. Ask your agent to export them as React for typed components with their stylesheets.

`diatomic preview` also gives you a chat with an agent you already have. Claude Code, Codex, Antigravity, OpenCode, Gemini CLI, Pi (with `pi-acp`) and Grok Build are found on your PATH and use their own sign-in; without one, your saved API key is used. Pick the agent, model and effort in the Ask panel, stop a turn, or undo the files it changed. **Auto** lets the agent change files in the project itself; **Ask** shows you each change first, to allow, decline or answer with something else. In Ask, commands follow the agent's own rules and it asks about the rest. Pi can't ask, so it only works in Auto.

When you chat with `diatomic` in a folder that has a `diatomic/` workspace, the preview starts with it; otherwise it starts the first time the agent saves a component. `--no-preview`, `--no-open` and `--preview-port` change that.

### Use Diatomic's tools from any MCP client

`diatomic setup` covers Claude Code, Codex, OpenCode, Gemini CLI, Antigravity and Pi. For another client, run `diatomic mcp` (or `npx -y @diatomic-app/cli mcp`) as a stdio MCP server in your project's folder. It needs no Anthropic credentials, since the client brings its own model. By hand, that's `claude mcp add diatomic -- npx -y @diatomic-app/cli mcp` or `codex mcp add diatomic -- npx -y @diatomic-app/cli mcp`.

For remote clients, `diatomic mcp --http` serves the design tools over MCP's Streamable HTTP transport at `/mcp` (default port 3333, `GET /healthz` for health checks). File and shell tools are never served over HTTP. Every tool carries the `title`, `readOnlyHint`, `destructiveHint` and `openWorldHint` annotations that Claude's and OpenAI's app directories require.

By default only the design tools are served: `design_scale`, `component_render`, `component_check` and `design_export`, plus `project_scan`, `project_context`, `project_import`, `source_change`, `component_list`, `component_save`, `component_data`, `component_examples_save`, `comments_list`, `comment_reply`, `theme_set` and `component_show`, which work on the `diatomic/` folder of the directory you started in and open the live preview when something is saved (`--no-preview` turns that off). Over HTTP, only the first four are served. Add `--with-file-tools` to also serve `read`, `write`, `edit` and `bash`, which Claude Code doesn't need because it has its own.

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

`apps/site` is the diatomic.app landing page and `apps/docs` is the documentation at doc.diatomic.app. Each deploys to Cloudflare with `pnpm site:deploy` or `pnpm docs:deploy`, or from GitHub Actions when the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets are set.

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
