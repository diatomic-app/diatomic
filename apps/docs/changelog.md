<!--
  Your release notes, shown at doc.diatomic.app/changelog, newest first.

  Start each release with a level-2 heading: "## 0.6.0 · 2026-12-20". Under it, write what you
  like: why you made the release, what you're excited about, what's next. Markdown works:
  paragraphs, - lists, **bold**, *italic*, `code`, [links](https://example.com), > quotes and
  ``` code blocks. Comments like this one don't show on the page.

  The entries below were drafted from CHANGELOG.md as a starting point. Rewrite them in your own
  words.
-->

## 0.20.1 · 2027-01-02

Fixes viewport-sized components (like `min-h-svh` / `100vh`) growing and zooming out the canvas when clicked, and adds clear `@Component` reference labels in the selection bar plus `@` / `@[component name]` autocomplete in the Ask chat composer.

## 0.20.0 · 2027-01-02

Set up your AI provider, log in or out, and inspect agent state right inside the live preview — plus a fix for Antigravity CLI MCP tool permissions.

- **Preview non-CLI setup wizard, login/logout & agent state:** When no agent is connected yet, the preview opens a centered 4-step setup wizard (**Provider → API key → Model → Connect**) with live model fetching (`POST /api/agents/models`), connection verification, and **Skip for now** (remembered for the current browser session). You can also open the wizard anytime from the agent menu to check agent status (`Ready`, `Saved key`, `Environment key`, `ant CLI`, or `Not signed in`), switch between local agents, configure Claude/OpenRouter/OpenAI/Google Gemini/Custom endpoints, or **Log out**. All credentials stay local in `~/.config/diatomic/config.json` (mode `0600`) and are never sent back to the browser.
- **Antigravity CLI (`agy acp`) MCP permissions:** Fixed an issue where Auto mode silently rejected Diatomic MCP tool calls (`project_context`, `brand_get`, `component_data`, etc.) from Antigravity CLI because `agy acp` reports them as `kind: "execute"` with `title: "MCP Tool <name>"` instead of a `diatomic_` prefix. Known Diatomic MCP tools are now recognized in both Auto and Ask modes.

## 0.19.2 · 2027-01-01

Faster previews, spec-first mock generation, interactive modal and overlay harnesses, and a new `diatomic mocks` command.

- **Spec-first mocks & `diatomic mocks`:** `inferDataNeeds()` now pulls fixtures, JSX spreads, and named test cases from `*.spec.*`, `*.test.*`, `__tests__/`, `__mocks__/`, `fixtures/`, and matching `diatomic/components/*.json` specs before falling back to app usages and smart defaults (with overlay visibility booleans defaulting to `true`). Run `diatomic mocks [component] [--overwrite] [--dry-run]` from the CLI, or let agents call the upfront `component_examples_generate` tool.
- **Interactive modal & overlay harnesses:** Controlled overlays (Modal, Dialog, Drawer, Sheet, Popover, Dropdown, Tooltip, Toast, Lightbox, Overlay) now mount open with safe close/change callbacks and a reopen trigger button across React/Preact, Vue, Svelte, and Solid.
- **Faster cold start, scanning & live reloads:** Caps Vite `optimizeDeps.entries` at 40 components on boot, parallelizes `walk()` and `scanProject()` with per-file stat caching, switches SSE reloads to slim `/?partial=1` partial updates, memoizes contrast readbacks in `frame-core.ts`, and uses per-component `c.version` URLs so unrelated rebuilds don't bust Vite's virtual module cache.
- **Canvas & chat polish:** Adds per-frame loading shimmers (lowering `OPEN_MAX_MS` to 2.5s), indexes frames in a `Map`, debounces `sessionStorage` pan/zoom writes with `will-change: transform`, updates freehand drawing `<path>` nodes incrementally, patches streaming chat messages in-place to preserve text selection, and adds search clear, empty state, and `↑`/`↓` keyboard navigation.
- **Fixes:** Coalesces duplicate rebuilds on `component_examples_save`, fixes element-selection wiring (`setPicking()`, `selections` state, `#pick-chips`, `--accent-soft` / `--line2` tokens), and resolves real paths in the file watcher so symlinked paths (like macOS `/var` → `/private/var`) reload reliably.

## 0.19.1 · 2027-01-01

Consistent loading and reloads, framework runtime parity, dynamic router/theme stubs, and imported TypeScript mock type resolution.

- **Scoped example reloads:** Rebuilds the live preview index when `diatomic/examples/*.json` changes or `component_examples_save` finishes, using per-component version hashes so updating one mock only reloads that frame.
- **Framework runtime parity:** Unifies shared runtime constants, hints, named export lookup, and `notes` reporting across React, Vue, Svelte, and Solid runtimes.
- **Updated stubs:** `next/router` now reads route state dynamically, with new `deps`-gated stubs for `next-themes`, `react-router`, and `react-router-dom`.
- **Config & mock type resolution:** Follows local `tsconfig.json` `extends` chains in `tsconfigAliases()`, exposes `error` on `ProjectViteExtras` when `vite.config` fails to load, and resolves imported TypeScript types in `inferDataNeeds()`.

## 0.19.0 · 2026-12-30

Run your project's build script automatically before previewing, or let agents trigger builds on demand over MCP.

- **`--build` for `preview`, `setup`, and `mcp`:** Detects your package manager (`pnpm`, `yarn`, `bun`, or `npm`) from the lockfile and runs `package.json`'s `build` script before starting the live preview. Passing `--build` to `diatomic setup` writes it directly into your agent's MCP config.
- **`project_build` MCP tool:** Agents can run a `package.json` build script (default `"build"`) on demand when components fail to render because workspace packages or generated assets haven't been built yet. Logs go to `stderr` over stdio MCP so JSON-RPC stays clean.

## 0.18.1 · 2026-12-28

Agents can now focus components on the canvas directly, generate mock data without extra tool discovery, and install fresh Homebrew releases right away.

- **`component_focus` & auto-focus:** Agents can call `component_focus` to open a component or page frame in the live preview and move the canvas into focus on it. Newly created frames added by the agent also auto-focus once they finish rendering.
- **Upfront mock data & focus tools:** `component_data`, `component_examples_save`, and `component_focus` are now included in the initial toolset with clearer instructions, so all models can populate realistic mock data in `diatomic/examples/` and focus frames right away.
- **Immediate Homebrew installs:** Stripped `--min-release-age` from `std_npm_args` in the Homebrew formula so newly published releases install immediately.

## 0.18.0 · 2026-12-27

Pick your model right after login, keep prototypes separate from production components, and spot what your agent just updated at a glance.

- **Model picker in `diatomic login`:** Fetches and lists all available models from your provider right after entering credentials, with numbered selection, `Enter` for the default, or manual model ID entry.
- **Prototypes section & `prototype_flag` MCP tool:** Agents (and the frame menu) can flag exploratory components as prototypes so they appear in a dedicated **Prototypes** section in the left sidebar with a `Prototype` badge, separate from production components.
- **Recently modified section:** Surfaces components recently edited by your agent or saved in the session at the top of the left sidebar.
- **Build prototypes into your project (`design_export` `outDir`):** Export React TSX, CSS, and `tokens.css` directly into a project directory (e.g. `src/components`) instead of only `diatomic/export/`.
- **Fixed live-frame responsive oscillation:** Hidden `opacity: 0` fixed overlays (such as floating pills) no longer trigger desktop/phone viewport oscillation loops.

## 0.17.0 · 2026-12-24

Sketch directly over components for your agent to see, and get embeddable component snapshots in any MCP host.

- **Canvas Draw tool (`D`):** Draw freehand strokes on any frame with color swatches, optional notes, and Undo/Clear/Save/Ask controls. Drawings save to `diatomic/drawings.json` and automatically attach to Ask prompts.
- **`drawings_get` MCP tool:** Reads saved drawings and renders composite PNG screenshots with your sketch overlaid on the component so agents can see exactly what you circled or pointed to.
- **Broad `component_show` snapshots:** Saves rendered PNGs to `/tmp/diatomic-snapshots/<id>.png` and serves `/api/snapshots/:id.png` from the preview server for hosts without MCP Apps support (like Pi Roam).

## 0.16.0 · 2026-12-23

Talk directly to your agent in the live preview, and let external MCP clients read your selected subcomponents.

- **Voice-to-text & spoken replies:** Dictate prompts straight into the preview's Ask box with the new microphone button (Web Speech API) and toggle spoken replies (`speechSynthesis`) to hear concise agent answers hands-free.
- **`selection_get` MCP tool:** Persists picked elements in `diatomic/selections.json` via `/api/selections` and exposes `selection_get` over MCP so external agents can inspect the exact targeted subcomponents.

## 0.15.0 · 2026-12-22

The left menu goes where you click, and your agent does more with fewer tokens.

- **The left menu works every time:** clicking a component brings it into view, even while others are still loading.
- **One call, many files:** the new `source_change` tool changes a colour, a class or any text across your project at once.
- **Know before you update:** `source_change` is on by default, so an agent connected through the local MCP can now edit your project's files without `--with-file-tools`. In the preview's Ask mode and the terminal, you're asked first. In other apps, their own tool permissions decide.
- **Fewer tokens:** Diatomic's own agent starts with 9 tools and loads the rest when it needs them, and scans return short lists. It also stops repeating calls that keep failing.

## 0.14.0 · 2026-12-22

Point at the thing you want changed, decide how much your agent does by itself, and see components at their real size.

- **Select and comment:** press V or right-click to select a component inside a frame, then comment on it or ask your agent about it. **Send to AI** starts a fresh chat from a comment.
- **Auto and Ask:** in Auto, the default, your agent changes files itself and you can undo each turn. In Ask, you see each change first and allow it, decline it or say what to do instead. Pi only works in Auto.
- **Components at their real size:** each one runs in a browser-sized window, so layouts no longer fold and cards are no longer cut off. Zooming over a frame zooms only the canvas.
- **Fewer tokens:** Diatomic's tools and its own agent send much less to the model, and Claude through OpenRouter is now cached.
- Clicking the problem count on a frame opens the Component panel at its checks.

## 0.13.1 · 2026-12-22

More room for the chat, and fixes from using the preview on a real project.

- The right side is now a strip of icons that opens the selected component or the chat, each at full height.
- A frame pulses while your agent updates it, so you can see what's changing.
- The agent's replies show bold, lists, code, tables and links properly, and the chat opens at the newest message.
- New components open on the canvas by themselves, and frames say "Updated" when a stylesheet or component they use changes.

## 0.13.0 · 2026-12-22

Your project's own components now show up right in the chat, and the preview can work with the coding agent you already use.

- **Components in the chat:** ask your agent to show a component and it runs live in chat apps that support MCP Apps. Other clients, including terminals, get a picture.
- **Chat with your own agent:** the preview finds Claude Code, Codex, Antigravity, OpenCode, Gemini CLI, Pi and Grok Build on your computer. Pick the agent, model and effort, stop a turn, or undo the files it changed.
- **Working examples:** dialogs, menus, tabs, selects and other components made of parts show a real example by default. This works for React only for now.
- **A calmer preview:** the canvas opens on the Diatomic mark, then zoom, panels and frames move smoothly. Large projects open much faster.
- `diatomic setup antigravity` connects Antigravity.

## 0.12.1 · 2026-12-21

Gemini tool-call `thought_signature` replay, first-click frame centering after async compilation, and mocked harness demos on the site and docs.

- Preserved and replayed Gemini `extra_content.google.thought_signature` (and `thought_signature`) on tool calls in `OpenAICompatibleProvider` so multi-turn tool use succeeds with Gemini models.
- Newly focused preview frames now automatically re-fit and center cleanly on the first click after async Vite compilation/resize, even when other frames post messages concurrently.
- Added mocked harness utilization demos to `diatomic.app` and the docs (`index` and `preview`), and updated the CLI, MCP, and Tools docs with `status`, `doctor --fix`, multi-provider `login`, Antigravity MCP config, and `brand_*` tools.

## 0.12.0 · 2026-12-19

New `diatomic status` and `diatomic doctor --fix` commands, live chat history and working indicators in both the terminal and preview, smoother frame focus and modal sizing, and relaxed API key validation.

- `diatomic status`: fast local snapshot showing the connected chat provider/model, configured coding agents (MCP), running preview server, detected project components/pages/tokens, and `diatomic/` workspace state.
- `diatomic doctor --fix`: applies safe automatic fixes (initializing `diatomic/` and running `diatomic setup`), detects an already-running Diatomic preview on the port, and reports multi-provider auth status.
- Terminal chat working spinner with elapsed timer, persistent prompt history (`~/.config/diatomic/history`, `0600`) with Up/Down recall, and `/history` to list current turns — mirrored by a live chat feed and typing indicator in the preview's right-hand agent panel.
- Focusing a frame keeps the left side menu open and glides smoothly, inner modal panels inside `fixed` backdrops are measured accurately so modals aren't clipped, and right-aligned dropdowns/popovers expand frames without oscillating.
- Relaxed `looksLikeApiKey()` to header-injection/whitespace/length validation so new key formats (such as Gemini `AQ.` keys) are accepted, and unwrapped JSON-array HTTP error bodies from Gemini.

## 0.11.0 · 2026-12-18

Connect Diatomic to Claude, OpenRouter, OpenAI, Google Gemini, or any custom OpenAI-compatible endpoint from `diatomic login`, alongside security hardening for the hosted MCP Worker, MCP App view, brand URL fetcher, and local preview server.

- `diatomic login` now lets you pick **Claude (Anthropic)**, **OpenRouter**, **OpenAI**, **Google Gemini**, or a **custom OpenAI-compatible** endpoint (Ollama, LiteLLM, Groq, etc.), or run `diatomic login <provider>` directly; switch anytime with `--provider`, `--base-url`, or environment variables (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`).
- Added a zero-dependency streaming `OpenAICompatibleProvider` in `@diatomic-app/agent` supporting SSE text, reasoning, and tool-call streaming.
- Hardened the Cloudflare MCP Worker (`apps/mcp`) with a 256 KB body size limit, POST-only `/mcp`, explicit `cpu_ms` limits, and defensive response headers, added a strict CSP meta tag and hex surface validation to the MCP App HTML view, added SSRF/redirect/size-limit protections to brand URL fetching, and enforced `Sec-Fetch-Site` + `X-Content-Type-Options: nosniff` in the local preview server.

## 0.10.0 · 2026-12-18

React component export, in-chat MCP Apps previews for Claude and ChatGPT, Gemini CLI and Pi setup with shared skills, and per-frame Light/Dark and responsive viewport controls in the preview.

- Export saved components as typed React (`.tsx`) files and stylesheets with `design_export` (`react: true`), including real hover, focus, pressed, disabled, and error states.
- `component_render` now renders an interactive in-chat preview in MCP Apps clients (Claude and ChatGPT) with every variant, state, size switch, and accessibility findings — with zero network requests.
- `diatomic setup` now connects Gemini CLI and Pi alongside Claude Code, Codex, and OpenCode, and installs shared Diatomic skills into `.agents/skills/` for every agent.
- **Light / Dark** and **Desktop / Tablet / Mobile** controls now live in the right-hand audit panel per frame (for both pages and components), defaulting each frame's theme to the top-bar interface theme unless overridden and reliably switching class-based, attribute-based, and `color-scheme` themes in both directions.
- Generated colors now pass accessibility contrast checks for any brand color (using focus rings where no fill stands out from both button and page), and pill badges/buttons render cleanly in all-states views.

## 0.9.0 · 2026-12-18

Brand guidelines come to Diatomic with a dedicated Brand page, agent MCP tools, and a consistency harness skill, alongside Svelte 5.61+ and live-frame stability fixes.

- Interpret existing brand guidelines (PDF, web page, Markdown, or HTML) with `brand_study` or derive them from your project's own tokens and components with `brand_infer`, then save both `diatomic/brand.md` and `diatomic/brand.json` with `brand_write`. Every rule shows its intent, a live Do / Don't example, and whether it came from a document, your designs, or a recommendation.
- Colour, typography, shape, spacing, and motion controls now live on the dedicated **Brand** page (`/brand`) with styled inputs, custom sliders, and live Brand Guidelines, keeping the default right sidemenu focused on Overview, Comments, and Layout.
- `diatomic setup claude` now installs the `diatomic-brand-guidelines` harness skill alongside `diatomic`.
- Clicking into input fields no longer resizes component frames, `@types/*` tsconfig path overrides no longer break Vite previews, and Svelte 5.61+ components mount cleanly without `invalid_bundler_config`.

## 0.8.0 · 2026-12-16

The preview focuses cleanly on your own components and connects directly to your Diatomic chat agent.

- The ask box in the audit panel now shows whether a live agent is connected or offline (`Agent connected`, `Agent working…`, or `Agent offline · copies prompt`) and sends prompts straight to `diatomic` chat when connected.
- Clicking a frame in the side menu or on the canvas closes the side menu and centers the frame cleanly, while overlapping frames and dragged layouts automatically reflow without colliding.
- Projects with React, Vue, Svelte, Solid, or Preact components no longer get starter components mixed into the sidebar, and untouched starters are cleaned up automatically.

## 0.7.0 · 2026-12-16

The preview has a new main screen, built so you can go through your frames one at a time and fix
what you find.

- A frames panel on the left lists your pages and components, with search (⌘K) and a problem count
  on each.
- An audit panel on the right shows the selected frame's checks and comments, and a box that copies
  a prompt for your agent. "Tweak by hand" opens the old inspector controls.
- A stepper at the bottom moves between frames with ← and →, and `[` and `]` hide the two panels.
- Commenting on your project's own components works now. Before, the click went to the component.

## 0.6.0 · 2026-12-16

Diatomic no longer needs Node.js to install, and the preview keeps up as you click around.

- Install with one line, or with Homebrew, without Node.js. `diatomic setup` points your agent at
  that install.
- Preview frames grow and shrink as you open accordions, menus and dialogs, and menus and dialogs
  drawn in a portal are no longer cut off. Neighbouring frames move out of the way.
- `component_data` works out what a component or page needs from your app's source (props, route
  params, query values and data) and drafts an example to render it with.
- Rule sets in `diatomic/rules/` let you make the accessibility checks stricter than WCAG AA.
- New entry points let Diatomic's design tools run on hosts without Node.js or Vite, such as a hosted
  MCP server.

## 0.5.0 · 2026-12-14

Diatomic now connects to your agent in one command, and the preview looks much more like your
real app.

- `diatomic setup` connects Diatomic to Claude Code, Codex or OpenCode, and `diatomic doctor` checks
  that a project can render.
- Frames render inside your app's own providers, with your Vite plugins, aliases and CSS.
- Desktop, tablet and mobile sizes, and light and dark mode, are toggles in the header.
- Vue 3 components and Nuxt pages render live, and TanStack Router routes render as pages.
