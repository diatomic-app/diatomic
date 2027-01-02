# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/) (with `0.x` breaking changes allowed in minor releases).

## [Unreleased]

## [0.20.1] - 2027-01-02

### Added

- **Component `@`-mention references in preview chat**: The floating selection bar now clearly displays the component reference (e.g. `@Button` or `@App › div "…"`), clicking **Ask** pre-fills that reference in the chat box, and typing `@` opens an autocomplete menu to insert `@Component` or `@[Component Name]` tokens that resolve to component names and file paths in prompts.

### Fixed

- **Viewport-sized components growing on click**: Keeps viewport-bound loop freezes armed across `pointerdown`/`pointerup` interactions in `stableSize()` so clicking inside components like `min-h-svh` / `100vh` inside `.dt-grid` padding no longer grows the frame or zooms out the canvas.

## [0.20.0] - 2027-01-02

### Added

- **Preview setup wizard, login/logout & agent state**: Opens a centered 4-step setup wizard (**Provider → API key → Model → Connect**) inside the live preview when no agent is connected (with live model fetching via `POST /api/agents/models`, connection verification, and **Skip for now**). Also accessible anytime from the agent menu to inspect agent state (`Ready`, `Saved key`, `Environment key`, `ant CLI`, or `Not signed in`), switch local agents, configure Claude/OpenRouter/OpenAI/Google Gemini/Custom endpoints, or **Log out**. Credentials remain local in `~/.config/diatomic/config.json` (mode `0600`) and are never sent back to the browser.

### Fixed

- **Antigravity CLI (`agy acp`) MCP permissions**: Recognizes known Diatomic MCP tools when `agy acp` reports them as `kind: "execute"` with `title: "MCP Tool <name>"` instead of a `diatomic_` prefix, fixing silent rejections in Auto and Ask modes.

## [0.19.2] - 2027-01-01

### Added

- **Spec-first mock extraction & batch generation**: `inferDataNeeds()` now extracts mock fixtures, JSX spreads, and named `it()`/`test()` cases from project test/spec files (`*.spec.*`, `*.test.*`, `__tests__/`, `__mocks__/`, `fixtures/`) and matching `diatomic/components/*.json` specs before falling back to app usages and smart defaults (defaulting overlay visibility booleans to `true`). Added `generateMocks()` / `describeMocksReport()` and the `diatomic mocks [component] [--overwrite] [--dry-run]` CLI command.
- **`component_examples_generate` tool**: Exposed upfront in the agent/MCP toolset so connected agents can bulk-generate or correct mocks in `diatomic/examples/` for repos without Storybook.
- **Interactive modal/overlay harnesses**: Added `detectOverlay()` and `overlayCallbacks()` in `frame-core.ts` and wrapped controlled overlay components (Modal, Dialog, Drawer, Sheet, Popover, Dropdown, Tooltip, Toast, Lightbox, Overlay) across React/Preact, Vue, Svelte, and Solid runtimes so they mount open with safe close/change callbacks and a reopen trigger button.

### Changed

- **Faster cold start & scanning**: Caps Vite `optimizeDeps.entries` at 40 components on initial boot, parallelizes `walk()` and `scanProject()` with bounded concurrency, caches per-file scan results by file stats (`mtimeMs`, `ctimeMs`, `ino`, `size`), and parallelizes initial preview page reads.
- **Slim partial live reloads**: SSE reloads now request `/?partial=1` (`x-diatomic-partial: 1`), returning only dynamic DOM fragments instead of re-sending inline CSS and `CANVAS_SCRIPT`.
- **Faster frame runtime**: Memoizes `rgba()` canvas readbacks, caches ancestor backgrounds per contrast pass, and skips redundant contrast checks until DOM, load, animation, transition, mode, or threshold changes occur.
- **Canvas & chat UX/performance**: Adds per-frame loading shimmers and lowers `OPEN_MAX_MS` to 2.5s, indexes frames by slug in a `Map`, debounces `sessionStorage` pan/zoom writes with `will-change: transform`, updates freehand drawing `<path>` nodes incrementally, patches streaming chat messages in-place by `data-msg-id` to preserve text selection, and adds search clear, empty state, and `↑`/`↓` keyboard navigation.

### Fixed

- **Per-component frame script versioning**: Uses `c.version` on `<script type="module">` URLs inside live frames so unrelated index rebuilds don't bust Vite's virtual module cache.
- **Duplicate rebuilds on `component_examples_save`**: Coalesces example rebuilds between `agentActivity` and `fs.watch` and lets `onBuild` own the single SSE `notify()` broadcast.
- **Element selection & CSS tokens**: Removes the duplicate `setPicking()` definition, declares `selections` state and renders `#pick-chips` in the Ask panel, wires `pick-focus`/`pick-remove`/`pick-clear` handlers, and defines `--accent-soft` and `--line2` tokens.
- **Symlinked-path file watching**: Resolves real paths in `liveProject` watcher and `dependents()` lookups so live reload and dependent frame notifications work on symlinked paths (such as macOS `/var` → `/private/var`).

## [0.19.1] - 2027-01-01

### Changed

- **Framework runtime parity**: Unified shared runtime constants, hints, named export lookup, and `notes` reporting across React, Vue, Svelte, and Solid runtimes.
- **Updated stubs**: Updated `next/router` stub to read route state dynamically and added `deps`-gated stubs for `next-themes`, `react-router`, and `react-router-dom`.

### Fixed

- **Scoped example reloads**: Rebuilds the live preview index when `diatomic/examples/*.json` changes or `component_examples_save` finishes, and switches to per-component version hashes so updating one component's mock only reloads that frame.
- **Config & mock type resolution**: Follows local `tsconfig.json` `extends` chains in `tsconfigAliases()`, exposes `error` on `ProjectViteExtras` when `vite.config` fails to load, and resolves imported TypeScript types in `inferDataNeeds()`.

## [0.19.0] - 2026-12-30

### Added

- **`--build` flag for `preview`, `setup`, and `mcp`**: Runs the project's `package.json` `build` script using the detected package manager (`pnpm`, `yarn`, `bun`, or `npm`) before starting the live preview, and writes `--build` into generated MCP server configs during `diatomic setup [agent] --build`.
- **`project_build` MCP tool**: Lets connected agents run a `package.json` script (default `"build"`) on demand when components fail to render due to unbuilt workspace packages or generated assets. Build output streams to `stderr` over stdio MCP so JSON-RPC stays clean.

## [0.18.1] - 2026-12-28

### Added

- **`component_focus` tool & auto-focus**: Opens a component or page frame in the live preview and moves the canvas into focus on it. Newly created frames added by the agent also auto-focus once rendered (`focusArriving`).

### Changed

- **Upfront mock data & focus tools**: `component_data`, `component_examples_save`, and `component_focus` are now exposed upfront in the agent's initial toolset alongside updated system and preview instructions so all models can generate mock data and focus frames without extra tool discovery.

### Fixed

- **Homebrew formula installation**: Strips `--min-release-age` from `std_npm_args` in the generated Homebrew formula so fresh releases install immediately.

## [0.18.0] - 2026-12-27

### Added

- **Model picker in `diatomic login`**: Fetches and lists all available models from the selected provider (`/v1/models` for Anthropic; `/models` for Gemini, OpenAI, OpenRouter, and Custom) right after entering credentials, with numbered selection and manual fallback.
- **Prototypes section & `prototype_flag` MCP tool**: Persists prototype flags in `diatomic/prototypes.json` (`/api/prototypes`), adds a frame menu toggle and `Prototype` badge, and groups flagged components in a dedicated **Prototypes** section in the left sidebar.
- **Recently modified section**: Shows components recently updated by the agent or saved in the session at the top of the left sidebar, with deduplicated stepper order.
- **`design_export` `outDir` option**: Writes exported React TSX, CSS, and `tokens.css` directly into a chosen project directory (e.g. `src/components`) to build prototyped components into the project.

### Fixed

- **Live-frame responsive oscillation**: Skips `opacity: 0` fixed overlays in `overlaysIn()` so hidden floating elements no longer cause desktop↔phone viewport oscillation loops.

## [0.17.0] - 2026-12-24

### Added

- **Canvas Draw tool (`D`) & `drawings_get` MCP tool**: Draw freehand strokes directly over any component frame with color swatches, optional notes, and Undo/Clear/Save/Ask controls. Drawings persist in `diatomic/drawings.json` (`/api/drawings`), attach to Ask prompts, and `drawings_get` renders composite PNG screenshots with the user's sketch overlaid on the component.
- **Snapshot file & preview URLs in `component_show`**: Saves rendered PNG snapshots to `/tmp/diatomic-snapshots/<id>.png` and exposes `GET /api/snapshots/:id.png` on the preview server so non-MCP-Apps hosts (like Pi Roam) can display or reference rendered previews.

### Changed

- Shortened and updated `README.md` for `0.16.0+`.

## [0.16.0] - 2026-12-23

### Added

- **Voice-to-text & spoken replies in the live preview** (`ALL-183`): Added a microphone dictation button (Web Speech API streaming directly into the Ask box) and a toggleable speaker button (`window.speechSynthesis`) to read concise agent replies aloud.
- **`selection_get` MCP tool & `/api/selections`** (`ALL-181`): Persists picked elements in `diatomic/selections.json` (`/api/selections` `GET`/`POST`/`DELETE` + SSE) and exposes `selection_get` over MCP so external agents can inspect selected subcomponents directly.
- Updated `apps/docs/pages/mcp.html` and `apps/docs/pages/tools.html` to document `selection_get`.

## [0.15.0] - 2026-12-22

### Added

- `source_change`: a new MCP tool that sets a CSS variable or replaces text across the project in one call. All the changes apply or none do, `dryRun: true` shows them first, and it skips hidden files, packages and lockfiles.
- `brand_infer` and `brand_study` can save their guidelines themselves with `save: true`, and `brand_write` can change single rules with `merge`.

### Changed

- **Agents connected through the local MCP server can now edit your project's own source files by default**, with `source_change`. Before, that needed `--with-file-tools`, which is still needed for `read`, `write`, `edit` and `bash`. `source_change` isn't served over HTTP. The preview's Ask mode and the terminal agent ask before it runs; in other apps, their own tool permissions decide.
- Diatomic's own agent starts with 9 tools and a search, and loads the rest when they're needed. This was tested against stand-in model APIs, not the real ones. If an API refuses it, every tool is listed as before.
- Diatomic's own agent doesn't run the same call a third time after it failed twice, until something changes. It stops after 8 steps in a row where every call failed, and doesn't send an unchanged long result again.
- `project_scan`, `project_context` and `brand_get` return short lists unless more is asked for. Long command output loses its middle.

### Fixed

- Clicking a component in the preview's left list always brings it into view. Before, it could stay off screen while it loaded, or be pushed away by a slower component.

## [0.14.0] - 2026-12-22

### Added

- Select a component inside a frame with the Select tool (V) or a right-click, then comment on it or ask your agent about it.
- "Send to AI" on a comment starts a new chat with it. `comments_list` says which component or element a comment is about.
- Auto and Ask modes in the preview's chat. In Auto, the default, your agent changes the project's files itself. In Ask, it shows you each change first, to allow, decline or answer with what to do instead. Pi can't ask, so it only works in Auto.
- `design_export` can save its files itself with `save: true`, and `project_scan` can search.

### Changed

- Diatomic's MCP tools and its own agent send the model less: results no longer carry their data twice, pictures are smaller, and tool definitions are shorter. `component_render` no longer returns CSS as text; use `design_export` for it.
- Diatomic's own agent caches Claude on OpenRouter and reuses the cached prompt between conversations.

### Fixed

- Components in the preview run in a browser-sized window, so they use their desktop layout, heights in `vh` no longer cut cards off, and menus open without moving their button. Cards a component stacks have a gap between them.
- Pinching or Ctrl/Cmd+scrolling over a frame zooms the canvas instead of the whole browser page, and so do Ctrl/Cmd and `+` or `-`.
- Clicking the problem count on a frame opens the Component panel at its checks.
- The agent's token count no longer adds cached tokens twice.
- `component_show` waits longer for a browser that is slow to start, instead of giving no picture.

## [0.13.1] - 2026-12-22

### Changed

- The preview's right side is a strip of icons that opens the selected component or the chat, one at a time and at full height.
- A frame pulses while the agent updates it, and so does its name in the frames panel.
- The agent in the preview's own chat no longer gets live components for its replies: the canvas shows them. Desktop coding agents still do.

### Fixed

- The agent's replies in the preview chat are formatted: bold, lists, quotes, code, tables and links no longer show as raw Markdown. The chat opens at the newest message, and stays put when you scroll up to read.
- A component created while the preview is open now opens on the canvas by itself, and frames say "Updated" when a stylesheet or component they use changes.
- The agent no longer says a live preview is shown "above" when there isn't one.

## [0.13.0] - 2026-12-22

### Added

- `component_show`: a new MCP tool that shows your project's own components and pages in the chat. They run live in clients with MCP Apps, and other clients get a picture.
- `diatomic setup antigravity` connects Antigravity, and `diatomic mcp -C` finds Tailwind classes in the project's folder.
- The preview's chat works with the coding agents installed on your computer: Claude Code, Codex, Antigravity, OpenCode, Gemini CLI, Pi and Grok Build, each with its own sign-in, or your saved API key. Choose the agent, model and effort in the side panel, stop a turn, and undo the files it changed. `diatomic status` lists the agents it found.
- Components made of parts (dialogs, popovers, menus, tabs, selects, tables and other shadcn/ui-style components) show a working example by default, put together from the parts they export. React only for now; stories and saved examples still come first.
- The preview's zoom, panels, frame sizes, menus and theme ease between states, and changes are instant under reduced motion. `[` and `]` also work after a click inside a frame.

### Fixed

- The preview canvas opens on the Diatomic mark and shows its frames once they're placed and rendered, instead of an empty frame with a heavy dark shadow in the corner. That was every frame in the project, piled up before the page arranged them.
- Projects with many components open much faster: a component's iframe is only created once its frame is opened.
- Cards and forms built with container queries get a sensible width in their frame, and charts no longer make their frame thousands of pixels tall.
- An open dialog or menu is no longer reported as "Renders nothing on its own".

## [0.12.1] - 2026-12-21

### Added

- Mocked harness utilization demos on the `diatomic.app` homepage landing area and in the docs (`index` and `preview`), plus updated docs for `diatomic status`, `diatomic doctor --fix`, multi-provider `diatomic login`, Antigravity MCP setup, and `brand_*` tools.

### Fixed

- Preserved and replayed Gemini `extra_content.google.thought_signature` (and `thought_signature`) on tool calls in `OpenAICompatibleProvider` so multi-turn tool use succeeds with Gemini models.
- Newly focused preview frames now automatically re-fit and center cleanly on the first click after async Vite compilation/resize, even when other frames post messages concurrently.

## [0.12.0] - 2026-12-19

### Added

- `diatomic status`: fast local snapshot showing the connected chat provider/model, configured coding agents (MCP), running preview server, detected project components/pages/tokens, and `diatomic/` workspace state.
- `diatomic doctor --fix`: applies safe automatic fixes (initializing `diatomic/` and running `diatomic setup`), recommends `--fix` when fixable checks are found, detects an already-running Diatomic preview on the port, and reports multi-provider auth status.
- Terminal chat working spinner (with elapsed timer on long turns), persistent prompt history (`~/.config/diatomic/history`, `0600`) wired into Up/Down arrow recall, and a `/history` command to list the current session's conversation turns.
- Live chat transcript feed (`GET /api/chat` + SSE `chat` / `chat-history` events), animated working/typing indicator, and Up/Down prompt history recall in the preview right-hand agent panel.

### Changed

- Focusing a frame in the preview now keeps the left side menu displayed and glides smoothly without double-snapping or re-snapping already-selected frames.
- Relaxed `looksLikeApiKey()` in `@diatomic-app/cli` from brittle provider prefix regexes to header-injection / whitespace / minimum-length validation so new key formats (such as Gemini `AQ.` keys) are accepted and validated by the provider API itself.

### Fixed

- Live preview component frames now expand and shift the grid when right-aligned dropdowns or popovers extend past the left or top edge of the frame (without oscillating), and measure inner modal panels rendered inside full-viewport `fixed` backdrops so modals aren't clipped.
- Unwrapped JSON-array HTTP error bodies (such as Google Gemini's `[{"error":{"message":...}}]`) in `OpenAICompatibleProvider` so API errors display cleanly instead of raw JSON.

## [0.11.0] - 2026-12-18

### Added

- Multi-provider `diatomic login` and chat support: connect Diatomic to Claude (Anthropic), OpenRouter, OpenAI, Google Gemini, or any custom OpenAI-compatible endpoint (Ollama, LiteLLM, Groq, etc.) via `diatomic login [provider]`, `--provider`, `--base-url`, or environment variables (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), backed by a new streaming `OpenAICompatibleProvider` in `@diatomic-app/agent` (ALL-176).

### Security

- Hardened the hosted Cloudflare MCP Worker (`apps/mcp`), MCP App view, brand guideline URL fetcher, and local preview server: added a 256 KB body size cap, POST-only `/mcp` enforcement, `limits.cpu_ms: 50`, and defensive response headers on Cloudflare Workers; added a strict `<meta http-equiv="Content-Security-Policy">` tag and hex surface validation in the MCP App HTML view; added SSRF protection (blocking loopback, RFC1918, link-local, and cloud metadata IPs across redirects), 15s timeouts, byte caps, and isolated `0700` temp dirs to `studyBrandSource`; and enforced `Sec-Fetch-Site` + `X-Content-Type-Options: nosniff` in the local preview server.

## [0.10.0] - 2026-12-18

### Added

- `diatomic setup` connects Gemini CLI (`.gemini/settings.json`) and Pi (`.pi/mcp.json`), and finds both on your PATH. Codex, OpenCode, Gemini CLI and Pi also get Diatomic's skills, in the `.agents/skills/` folder they share; only Claude Code had them before (ALL-174).
- React export: `design_export` takes `spec` or `name` for one component, or neither for every saved one, and with `react: true` writes a typed component (`react/<name>.tsx`) and its stylesheet for each, with real hover, focus, pressed, disabled and error states (ALL-140).
- `component_render` shows its result in the chat, in clients that support MCP Apps such as Claude and ChatGPT: every variant and state with your theme, a size switch, and the accessibility findings. The view loads nothing from the network. Other clients get the same result as text (ALL-140).

### Changed

- The text of a `component_render` result holds the HTML of one size in its first state instead of every instance, so a full button no longer comes close to clients' result limits. `structuredContent` still holds them all, and gains `title`, `kind` and `surface` (ALL-140).

### Fixed

- Generated colors pass the accessibility checks for any brand color. Some, such as `#4f46e5`, gave buttons a focus fill under 3:1, or focus and hover text under 4.5:1. Where no fill stands out from both the button and the page, the button shows a focus ring (ALL-140).
- Badges and pill buttons draw as pills in the all-states view, as they export, instead of ovals, and an input's error message no longer shows escaped characters (ALL-140).
- Preview Light / Dark and Desktop / Tablet / Mobile controls now live in the right-hand audit panel per frame (for both pages and components), with the top-bar interface theme setting the default per-frame theme unless overridden; Light / Dark actively switches class-based (`.dark`/`.light`), attribute-based (`data-theme`, `data-mode`, `data-color-scheme`, `data-bs-theme`, `data-mantine-color-scheme`), and CSS `color-scheme` themes in both directions without getting stuck, re-asserts via `MutationObserver`, and syncs on iframe load.

## [0.9.0] - 2026-12-18

### Added

- Brand guidelines engine (`studyBrandSource`, `inferBrand`, `saveBrand`, `loadBrand`, `renderBrandMarkdown`, `checkBrandCompliance`) supporting local Markdown/HTML/text/PDF files, raw text, and public web or PDF URLs (with pure-Node `FlateDecode` PDF text extraction and HTML `<style>`/`<meta>` brand hint parsing), saving both `diatomic/brand.json` and `diatomic/brand.md` with explicit `document`, `inferred`, and `recommended` source labels (ALL-153).
- MCP tools `brand_get`, `brand_study`, `brand_infer`, and `brand_write`, plus the `diatomic-brand-guidelines` harness skill installed by `diatomic setup claude` to enforce consistent brand guideline workflows.
- Dedicated styled Brand page (`/brand`, toggled via `Canvas | Brand` in the preview header) housing Colour, Typography, Shape & Spacing, and Motion controls alongside live Brand Guidelines cards with source filters and side-by-side `Do` / `Don't` examples; the default right sidemenu now shows a compact Brand link card, Comments, and Layout.

### Fixed

- Input-click component resize bug in live preview frames: added width feedback-loop detection in `stableSize`, restricted `contentSize` anchored-overlay margins to overlays protruding outside the grid, skipped `noteInteraction()` on plain text-input clicks and keystrokes, removed the `+2px` width ratchet on non-page component frames, and prevented spec input clicks from zooming/refitting the canvas.
- Svelte 5.61+ `invalid_bundler_config` preview crash: added `"browser"` to Vite `resolve.conditions`, preserved side-effect-only Svelte runtime modules (`svelte/internal/init-operations`, `svelte/internal/disclose-version`) in `optimizeDeps`, and explicitly pre-bundled and imported them from the target project's `svelte` exports.
- Live preview resilience: skipped `@types/*` `tsconfig.json` path overrides (such as `"react": ["./node_modules/@types/react"]`) and made global CSS imports non-fatal in `loadAndMount`.

## [0.8.0] - 2026-12-16

### Added

- Preview ask box shows live agent connection and busy status (`Agent connected`, `Agent working…`, or `Agent offline · copies prompt`), adds `POST /api/prompt` and `/events` `status` updates on `PreviewServer`, and connects the `diatomic` interactive chat CLI so prompts run or steer the agent directly (falling back to copying when offline) (ALL-167).

### Fixed

- Preview frame placement and side-menu interactions: selecting a frame in the side menu or on the canvas collapses the left side menu before focusing, newly opened live frames re-fit once sized, dragging saves only the moved frame instead of freezing all frames at placeholder coordinates, `place()` resolves overlapping frames, `.frame-title` stays clear at low zoom, and `.side` / `.stepper` stay responsive without scrolling `.canvas` (ALL-166).
- Preview workspace setup shows starter components only when no renderable components are found across any supported framework (React, Vue, Svelte, Solid, Preact) and prunes untouched starter specs on re-setup or import while keeping edited specs (ALL-152).

## [0.7.0] - 2026-12-16

### Changed

- The preview's main screen is redesigned (ALL-155). A frames panel on the left lists pages and components with search (⌘K) and problem counts. An audit panel on the right shows the selected frame's checks, its comments, a box that copies a prompt for your agent, and "Tweak by hand" for the old inspector controls. A stepper at the bottom moves between frames (← →), and `[` and `]` hide the two panels.

### Fixed

- Commenting on the project's own (live) components works. The frame's iframe used to take the click.

## [0.6.0] - 2026-12-16

### Added

- The hosted MCP server (`apps/mcp`): the four stateless design tools over Streamable HTTP at `/mcp` on Cloudflare Workers, with per-IP rate limiting, logs that hold no tool arguments or results, `/healthz` and OpenAI's domain challenge. Not deployed yet. New entry points `@diatomic-app/design/core`, `@diatomic-app/agent/design-tools` and `@diatomic-app/cli/mcp-core` let it run without Node.js or Vite (ALL-139).
- Install without Node.js: `curl -fsSL https://diatomic.app/install.sh | sh` (macOS, Linux) and `install.ps1` (Windows) download Node.js LTS, check it against its SHA-256, and install the CLI into `~/.diatomic` without admin rights. A Homebrew formula is generated by `scripts/homebrew-formula.mjs`. `diatomic setup` points agents at the installed command instead of npx (ALL-138).
- diatomic.app has a privacy policy, terms of service and a support page, linked from every page's footer. Directory listing text, a 512px icon with a transparent background and the OpenAI review set are in `docs/listing.md` (ALL-141).
- Rule sets: a team's stricter accessibility thresholds (text, large text and UI contrast, target size, required focus state) as JSON in `diatomic/rules/`. The strictest of each wins, and a rule set can only tighten WCAG AA, never loosen it. Spec checks, `component_check`, the problem count and live frames' contrast check use them. They are the first extension type under the new [extension policy](docs/extensions.md) (ALL-134).
- `component_data` tool: before saving examples, the agent reads what a component or page needs from the app's source (props and their types, route params and query values, fetches, query hooks, loaders, stores and data files) and the props the app passes where it renders it, following those props to the data files they come from. It returns a draft example filled from that data, and the `diatomic` skill tells agents to use it instead of guessing props (ALL-146).

### Changed

- Preview frames follow their content as you interact: opening an accordion, menu or dialog grows the frame and closing it shrinks it back. Menus, popovers and dialogs drawn in a portal count toward the frame's size, neighbouring frames slide out of the way, and the canvas keeps the frame in view, respecting reduced motion (ALL-149).
- Stable APIs are now listed on the docs' Stability page: the component spec format, the DTCG token export, MCP tool names and arguments, workspace files and CLI commands. The rest is experimental (ALL-133).
- Component specs are saved with `specVersion: 1`. Specs without one read as version 1; a spec from a newer Diatomic is refused with a message to update.
- Releases use Changesets: each pull request that changes a package adds one (`pnpm changeset`), CI checks it, and `pnpm version-packages` writes the versions and package changelogs.

## [0.5.0] - 2026-12-14

### Added

- `diatomic setup [claude|codex|opencode|all]` connects Diatomic to Claude Code (`.mcp.json` and a `diatomic` skill), Codex (`.codex/config.toml`) or OpenCode (`opencode.json`) in one command. `diatomic doctor` checks a project can render in the preview and says what to fix.
- Frames render inside the project's own providers: a `diatomic/preview.tsx` default export that takes `children`, or the decorators in `.storybook/preview`. A frame that fails for want of a provider says so and points to the wrapper.
- The project's `vite.config` plugins that affect CSS (such as `@tailwindcss/vite`), its aliases and `define` are used in frames.
- The preview opens on the most recently changed component or page, and on frames you or the agent edit. `diatomic preview <file>` (or `?open=<file|name>`) opens on that one. Which frames are shown is remembered per project; "Show all frames", "Only the selected" and "Hide frame" change it.
- TanStack Router file routes render as pages (`Route.options.component`), with `(group)` folders, `.lazy` files and `-`-prefixed folders handled.
- The problem count is a button that steps through frames with problems. Double-clicking a frame focuses it.
- A Desktop / Tablet / Mobile toggle in the header shows pages at 1280 × 800, 768 × 1024 or 390 × 844, so their media queries apply. It is remembered per project.
- A Light / Dark toggle in the header shows every frame in light or dark mode, remembered per project. Frames get the `dark` class on their root (Tailwind and shadcn themes), and theme code that asks for `prefers-color-scheme` (a "system" theme) is told the chosen mode. The contrast check blends see-through backgrounds and rechecks once colour transitions settle.
- A dark theme for Diatomic's own interface: the ◐ button in the header, remembered in this browser.
- A page shown alone, outside its app layout, is inset 24px like a component frame, so its content doesn't touch the frame's edge.

- The preview header names the project (from `package.json`, else the folder) and its git branch.
- Framework detection: each component file is matched to React, Vue, Svelte, Solid or Preact from the nearest `package.json` files, so `.tsx` files in Solid and Preact projects aren't treated as React. `project_scan` and `project_context` name the frameworks, and the agent writes new components in them. `ProjectScan` and `ProjectContext` gain `frameworks`.
- Vue 3 components render live, in their variants or their Storybook stories (template stories included). Nuxt pages (`pages/`, `app/pages/`) render whole; in Nuxt projects, auto-imports (`ref`, `useRoute`, `useFetch` …), auto-registered components, `NuxtLink`, `ClientOnly`, `NuxtImg` and the `~`/`@` aliases work, with Nuxt's server-side helpers stubbed.
- A narrow frame's title keeps the start of its name next to its problem count, instead of only "⌗".
- Pages show in a 1280 × 800 browser window and scroll inside it, so layouts sized to the window (`100vh`) look as they do in a browser. A component frame whose content is sized by the window stops growing instead of growing without end, and one whose content flips between two sizes as the frame resizes (media queries) settles at the larger, so the canvas no longer jumps.
- Pages show inside their app layout by default, so they look as they do in the app; "Show page alone" in the frame's menu turns it off for a page, saved in `layout.json` (`alone`). It uses `src/App.vue` or Nuxt's `app.vue` (with `<RouterView>`/`<NuxtPage>`), Next.js `app/layout` or `pages/_app`, and SvelteKit's root `+layout.svelte`. If the layout fails, the page shows alone with a note.
- Frames load the app's own global styles: style imports in its entry (`src/main.ts`), root layout (`app/layout.tsx`, `pages/_app.tsx`, `src/routes/+layout.svelte`) and shell, and a Vue shell's unscoped `<style>` blocks (`App.vue`, `app.vue`), as well as a conventional `globals.css`. `LiveBuild` gains `styles`.
- Vue apps with `vue-router` get an in-memory router in each frame, at `/`, so components that use `useRoute()`, `useRouter()`, `$route` or `RouterLink` render on their own.
- Svelte 5 components render live (Svelte 4 syntax too, on Svelte 5), in their variants or their Storybook stories. SvelteKit pages (`src/routes/**/+page.svelte`) render whole, with `$lib` and `$app/*` (`navigation`, `stores`, `state`, `environment`, `paths`) stubbed. A project on Svelte 4 is told the preview needs Svelte 5.
- Solid 1 and Preact 10+ components render live, with hot reload. Preact runs through `preact/compat`. A project renders one JSX framework (React, Solid or Preact: the one most of its components use); components of another say so instead of breaking.
- Buttons take `shape`: `rounded` (the theme radius, default) or `pill`.

- Agent can now save mock data for any component or page with `component_examples_save`; saved to `diatomic/examples/<component>.json`, rendered instead of guessed variants, and supports props, children, and page route params/query.

### Changed

- A frame whose page can't be made (a broken PostCSS setup, say) shows the error instead of stopping the preview.
- The live preview runs on Vite instead of esbuild: frames update in place and keep their state, a component that doesn't compile shows its own error (missing `sass` or `less` and unresolved imports are said plainly), path aliases come from `tsconfig.json`, and `next/link`, `next/image`, `next/head`, `next/navigation` and `next/router` are stubbed so components that use them render on their own. Frames load from their own local port, so they no longer need files served to any origin. Vite's cache lives in the temp folder.
- Breaking (`@diatomic-app/design`): `buildLive` and `liveFrameHtml` are gone; `indexLive` returns what to render (`LiveBuild` loses `assets`, `cssError` and `builtAt`, and gains `version`). `esbuild` is no longer a dependency; `vite` and `@vitejs/plugin-react` are.

- A focused button shows a solid fill instead of an outline ring, which could be clipped into a stray edge. The fill stands out 3:1 from the resting button and the canvas, and the accessibility check enforces it. Cards and inputs keep their ring.

### Fixed

- A contrast ratio just under the minimum read as meeting it ("4.5:1; it needs 4.5:1"). Ratios are now rounded down.
- A calmer sidebar: Comments drops its help text and lists accessibility findings one line per component, and Layout fits on three rows (arrange, reset, how many frames are shown with one Show all / Only selected link), with the shortcuts folded under "Shortcuts".
- Docs site: the selected page in the sidebar is a soft tint of the brand colour with coloured text, instead of a coloured edge, and copy buttons no longer change border colour on hover. Hover changes fade in.
- Frames that showed nothing ("Cannot read properties of null (reading 'useContext')") because React loaded twice.
- A framework counted as installed when it was only on `NODE_PATH`.

## [0.4.0] - 2026-12-13

`@diatomic-app/rules` is now part of `@diatomic-app/design`, and `@diatomic-app/mcp` is now part of `@diatomic-app/cli` (`diatomic mcp`). Both old packages are deprecated.

### Added

- `project_context` tool: the project's pages (Next.js `app/` and `pages/` routes, or a `routes/` folder) and docs (README, `docs/`, design and contributing guides, MDX), so the agent reads the closest pages and the rules before it builds. The system prompt and MCP instructions tell the agent to start there.
- The preview renders the project's pages too, whole and at desktop width, under **Pages** in the sidebar.

- Frames light up in the agent's colour while the agent changes them, with an "Agent editing" marker in the header, and flash "Updated" when their source changes for any other reason (Claude Code, your editor).
- The Library shows the project's own colors, with their names and source file.

- The preview renders the project's real React components from source, with the project's own CSS built by its own PostCSS setup (Tailwind included). Each component shows in its variants, or its Storybook stories when it has some, in a sandboxed frame with the app's background. Each frame checks text contrast, reports errors, and updates when the source changes.

### Changed

- The diatomic.app site is static files only: p5.js comes from the pinned npm package (checked by the lockfile) instead of a Worker that fetched it from a CDN. A GitHub Action deploys it on changes to `main` once Cloudflare secrets are set.

- A cleaner preview: more room between frames, titles that don't run into each other, Fit that keeps everything in view while frames load, clearer sidebar and inspector spacing.
- Font and spacing controls are tucked into a closed "Type and spacing" section, and the Library no longer lists spacing and type scales: the agent takes those from the theme.

- `diatomic import` and `project_import` save the project's design tokens as the theme and no longer write stand-in specs for the project's components; the preview renders the real ones. Stand-ins from an older import are removed. `--overwrite` is gone.
- Import no longer guesses a component's kind (button, input, card, badge) from its name.

- Three packages instead of five: `@diatomic-app/rules` is now part of `@diatomic-app/design`, and the MCP server (`@diatomic-app/mcp`) is now part of `@diatomic-app/cli`.
- Every package shares one version. CI checks it, and a `v*` tag publishes from GitHub Actions with provenance.

- A smaller CLI: `diatomic --help` fits on one screen (everything else is in `--help-all`), the chat starts with one line, and import prints a two-line summary instead of every component. The commands live in their own files.
- Builds start from an empty `dist/`, so files from an old build can't be published.

### Fixed

- A broken `comments.json`, `layout.json` or `theme.json` is no longer treated as empty and overwritten on the next save. The preview names the broken file instead.
- Comments, layout and theme are written whole (temporary file, then rename) and one change at a time, so edits from the browser and the agent at once can't drop each other.
- The preview says when a save fails instead of failing silently.
- Project import gives each component in a file only its own variants (`buttonVariants` → `Button`, `ButtonProps` → `Button`), instead of every variant in the file.

## [0.3.0] - 2026-12-13

### Added

- Frames show live, clickable components by default, with real hover, focus and press. All states are a ⋯ menu or right-click away, per frame (saved in `layout.json`).
- Motion: theme `motionDuration` and `motionEasing`, and per-component `motion` (duration, easing, pressScale, hoverLift), in the component CSS, CSS variables and DTCG tokens. Respects `prefers-reduced-motion`.
- Inspector panel for fine control of the selected component or the theme; edits save to `diatomic/`.
- Export menu in the header.

- The preview is now a canvas like Figma and Paper: a sidebar with Library, Components, Comments and Layout panels, and a pannable, zoomable canvas with a frame per component. Frames can be selected and dragged, and positions save to `diatomic/layout.json`. Live reload keeps the view, selection and open panels.
- Comments: pin feedback to a frame (C, or the Comment tool), reply, resolve. Saved to `diatomic/comments.json`. The agent and MCP get `comments_list` and `comment_reply`.
- The preview server refuses writes from other origins and unknown host names.

- Pull the design system from the project: `scanProject` reads tokens (CSS variables, Tailwind v4 `@theme`, Tailwind config colors, SCSS variables, DTCG files) and React, Vue and Svelte components with their variant props, and infers a Diatomic theme and component specs.
- `diatomic import`, and `diatomic preview` now imports from the project on first run instead of always using starter components.
- `project_scan` and `project_import` tools for the agent and MCP.
- Imported specs keep a `source` with the file, component name and variant props as written; the gallery shows them.

### Fixed

- A font stack with double quotes broke the gallery's inline styles. Font families are now normalized to single quotes, and markup in `fontFamily` is refused.

## [0.2.0] - 2026-12-13

### Added

- `@diatomic-app/rules`: `colorRoles(seed)` derives primary, secondary, danger, surface, border, focus and disabled colors, with contrast fixed to WCAG 2.2 minimums; plus `contrastRatio` and other color helpers.
- `@diatomic-app/design`: component specs (button, input, card, badge), a renderer for every variant and state, accessibility checks (text contrast, UI contrast, focus, target size, accessible names), DTCG/CSS exports, and a live browser preview that reloads when the `diatomic/` folder changes.
- `diatomic preview`: opens the component gallery in the browser. Chat and `diatomic mcp` start it too once there is a workspace.
- Agent and MCP tools: `component_render`, `component_check`, `design_export`, `component_list`, `component_save` and `theme_set`.

## [0.1.0] - 2026-12-13

### Added

- `docs/open-core.md`: what stays MIT in this repository and what a future hosted service would hold.
- Repository scaffold: MIT license, README, contributing guide, code of conduct, security policy, issue and PR templates, secret scanning in CI.
- pnpm monorepo toolchain: TypeScript, Vitest, Biome, and CI for lint, typecheck, build and test.
- `@diatomic-app/rules`: `spacingScale` and `typeScale` generators.
- `@diatomic-app/agent`: agent loop adapted from pi (MIT), an `Agent` class with steering, follow-ups and abort, the Anthropic provider (Claude Opus 5.5 by default, streaming, adaptive thinking, server-side refusal fallbacks), and `read`, `write`, `edit`, `bash` and `design_scale` tools.
- `@diatomic-app/mcp`: Diatomic's tools as an MCP server over stdio or stateless Streamable HTTP, with MCP tool annotations on every tool.
- `diatomic login` / `diatomic logout`, and a first-run setup that walks new users through creating an Anthropic API key.
- `@diatomic-app/cli`: the `diatomic` command, with `diatomic mcp` for Claude Code (`claude mcp add diatomic -- diatomic mcp`), for a chat in the terminal or a one-shot prompt with `-p`. Asks before it writes files or runs commands unless you pass `--yolo`.
