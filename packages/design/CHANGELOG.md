# @diatomic-app/design

## 0.20.1

### Patch Changes

- Fix viewport-bound components (e.g. `min-h-svh` / `100vh`) growing and zooming out the canvas when clicked, and add clear `@Component` reference labels in the selection bar plus `@` / `@[component name]` autocomplete and resolution in the Ask chat composer.

## 0.20.0

### Minor Changes

- 86d877c: Add preview setup, login/logout, and agent state controls inside the live preview's agent menu, and fix Antigravity CLI (`agy acp`) MCP tool permission matching in Auto and Ask modes.

## 0.19.2

### Patch Changes

- Add spec-first mock extraction in `inferDataNeeds()` (test/spec fixtures, spreads, named test cases, and matching `diatomic/components/*.json` specs with smart overlay/prop defaults), `generateMocks()` / `describeMocksReport()` batch mock generator, and built-in interactive overlay harnesses (`detectOverlay()` / `overlayCallbacks()`) across React/Preact, Vue, Svelte, and Solid runtimes.
- Use per-component `c.version` on the live frame `<script type="module">` URL so unrelated index changes no longer bust Vite's virtual module cache.
- Cap `optimizeDeps.entries` at 40 components during cold Vite start for large repositories.
- Coalesce `examples` rebuilds in `startPreview()` without duplicate `notify()` calls, parallelize initial `GET /` / `GET /brand` reads, and add partial HTML reloads (`?partial=1` / `x-diatomic-partial: 1`) that omit CSS and `CANVAS_SCRIPT`.
- Parallelize `walk()` and `scanProject()` with bounded concurrency and an in-memory per-file scan cache keyed on file stats (`mtimeMs`, `ctimeMs`, `ino`, `size`).
- Memoize `rgba()` lookups, cache ancestor backgrounds per pass, and skip redundant contrast checks in `frame-core.ts` when nothing has invalidated them.
- Fix duplicate `setPicking()` definition, missing `selections` state declaration, missing `#pick-chips` container, and undefined `--accent-soft` / `--line2` CSS tokens.
- Resolve real paths in `liveProject` file watcher and `dependents()` lookup so file changes and dependent frame updates work reliably on symlinked paths (e.g. macOS `/var` → `/private/var`).
- Lower `OPEN_MAX_MS` to 2.5s, add per-frame loading shimmer overlays, index frames in a `Map` for O(1) lookup, debounce `sessionStorage` view writes with `will-change: transform` during pan/glide, update active drawing `<path>` incrementally, patch streaming chat messages in-place by `data-msg-id`, and add search clear, empty state, and `↑`/`↓` keyboard navigation.

## 0.19.1

### Patch Changes

- Rebuild live preview index when `diatomic/examples/*.json` changes or `component_examples_save` finishes, and switch to per-component version hashes so updating one component's mock only reloads that frame.
- Unify shared runtime constants, hints, named export lookup, and `notes` reporting across React, Vue, Svelte, and Solid runtimes.
- Update `next/router` stub to read route state dynamically and add `deps`-gated stubs for `next-themes`, `react-router`, and `react-router-dom`.
- Follow local `tsconfig.json` `extends` chains in `tsconfigAliases()`, expose `error` on `ProjectViteExtras` when `vite.config` fails to load, and resolve imported TypeScript types in `inferDataNeeds()`.

## 0.19.0

No changes in this release.

## 0.18.1

### Patch Changes

- Expose `component_data` and `component_examples_save` upfront with clear system prompt instructions so all models can generate mock data, and add `component_focus` (plus auto-focus for newly created frames) so agents can bring new or changed components into focus on the canvas.

## 0.18.0

### Minor Changes

- 7638275: - `diatomic login` now fetches and lists all available models from the chosen provider right after entering credentials so you can pick from the list (with manual entry fallback).
  - Added prototype flagging (`prototype_flag` MCP tool, `/api/prototypes`, and frame menu toggle) with a dedicated **Prototypes** section in the preview's left sidebar and `Prototype` frame badge.
  - Added a **Recently modified** section at the top of the preview's left sidebar showing components recently updated by the agent or saved in the session.
  - Added `outDir` to `design_export` so agents can build/export prototyped components directly into a project directory (e.g. `src/components`).
  - Fixed a live-frame responsive oscillation glitch caused by `opacity: 0` fixed overlays (such as hidden floating pills) being treated as open modals.

## 0.17.0

### Minor Changes

- 799b829: Add canvas Draw tool (`D`) with color swatches, optional notes, and `drawings_get` MCP tool for composite component+drawing screenshots; expose saved snapshot paths and `/api/snapshots/:id.png` URLs in `component_show` for non-MCP-Apps hosts.

## 0.16.0

### Minor Changes

- 4ced73e: Add click-to-select element picking (`Select` / `D` + `selection_get`), `component_show` for project components, `diatomic setup antigravity`, and voice-to-text + spoken replies in the live preview.

## 0.15.0

### Minor Changes

- 49339db: Diatomic uses fewer tokens again. Its own agent starts with the tools most work needs and loads the rest on demand, stops repeating calls that keep failing, and doesn't send the same result twice. The new `source_change` tool sets a CSS variable or replaces text across the project in one call. `project_scan`, `project_context` and `brand_get` return only what's asked for, and `brand_infer` and `brand_study` can save their guidelines themselves with `save: true`.

### Patch Changes

- 791b3c0: Clicking a component in the left list always brings it into view. Before, a frame that opened far off screen never loaded, one that loaded in time could be pushed away by a slower one, and two loading together could be measured too early.

## 0.14.0

### Minor Changes

- 21c6ab6: The preview's chat has an Auto and an Ask mode. In Auto, the default, your agent changes the project's files itself. In Ask, it shows you each change first, to allow, decline or answer with what to do instead.
- 47dd14b: Components in the preview get the space they have in the app. Each one runs in a browser-sized window and the frame shows the part it takes up, so it uses the desktop layout, heights in `vh` no longer cut cards off, and menus open without moving their button. Boxes sized as a share of their parent are no longer narrower than their content, and a component made of several cards has a gap between them. Pinching or Ctrl/Cmd+scrolling over a frame zooms the canvas instead of the whole browser page, and so do Ctrl/Cmd and `+` or `-`.
- 5995423: Diatomic's tools use fewer tokens. Results no longer carry their data twice, which also means Claude Code's model now reads the text instead of raw data. `component_render` and the pictures from `component_show` are smaller, tool definitions are shorter, `design_export` can save its files itself with `save: true`, and `project_scan` can search. Diatomic's own agent caches Claude on OpenRouter and reuses the cached prompt between conversations, and its token count no longer adds cached tokens twice.
- b9f6ba4: Select a component inside a frame with the Select tool (V) or a right-click, then comment on it or ask your agent about it. "Send to AI" on a comment starts a new chat with it. `comments_list` says which component or element a comment is about.
  
  Clicking the problem count on a frame opens the Component panel at its checks.

## 0.13.1

### Patch Changes

- fe4857b: Format the agent's replies in the preview chat: bold, lists, quotes, code, tables and links no longer show as raw Markdown. The chat is taller, opens at the newest message and stays put when you scroll up.
- 54a98f9: The preview's right side is now a strip of icons that opens the selected component or the chat, each with the full height. A frame pulses while the agent updates it, and its name does in the frames panel. The agent in the preview's chat no longer gets live components for the chat: the canvas shows them.
- 4cc82ee: A component created while the preview is open now opens on the canvas by itself, and frames say "Updated" when a stylesheet or component they use changes. An agent in the preview's chat or a terminal no longer says a live preview is shown above when there isn't one.

## 0.13.0

### Minor Changes

- 6405739: Components made of parts now show a working example by default. Dialogs, popovers, menus, tabs, selects, tables and other shadcn/ui-style components used to show an empty frame or just their name; the preview now puts their exported parts together, so you can open and use them in the frame. Cards and forms built with container queries get a sensible width instead of being squeezed, and a component that fails because its data is missing says how to add an example. React only for now; stories and saved examples still come first.
- 4d83f07: The preview's chat works with the coding agents you already have. `diatomic preview` finds Claude Code, Codex, Antigravity, OpenCode, Gemini CLI, Pi (with `pi-acp`) and Grok Build on your computer and sends prompts to the one you pick, using that agent's own sign-in, with Diatomic's tools connected. A menu in the side panel chooses the agent, model and effort. You can stop a turn, and undo the files it changed in a git project. With no agent installed, the chat uses your saved API key. From the preview an agent can read and change files in the project; other commands follow the agent's own rules, and what it would have asked about is refused unless you start with `--yolo`. `diatomic status` lists the agents it found.
- 616e278: Show your project's own components in the chat: the new `component_show` MCP tool runs a component or page live in clients with MCP Apps, and gives other clients a picture. `diatomic setup antigravity` connects Antigravity. `diatomic mcp -C` now finds Tailwind classes in the project's folder.
- 427e083: The preview moves smoothly: zooming, fitting, focusing, arranging, resizing and showing panels all ease into place, and menus, comments and messages fade in and out. When a component's variants change, the new version crossfades in instead of flashing an empty frame. The `[` and `]` panel shortcuts now work after a click inside a frame, and zooming to 100% stays centred. Turning on reduced motion in your system settings turns all of it off.

### Patch Changes

- 1e5b865: Show an opening screen on the preview canvas until its first frames are ready, and open large projects much faster.
- e28ffee: An open dialog or menu no longer gets the "Renders nothing on its own" finding.

## 0.12.1

### Patch Changes

- 4138f89: Re-fit a newly focused frame after async resize settles and add mocked harness demos to the site and docs.

## 0.12.0

### Minor Changes

- 3d5ea99: Add persistent chat history and working indicators across both the terminal chat and live preview right panel, relax `looksLikeApiKey()` from brittle provider prefix regexes to header-injection/length validation, and unwrap JSON-array HTTP error bodies (such as Gemini's error format).

### Patch Changes

- 20b6477: Fix live preview frame resizing for left/top-overflowing popovers (like right-aligned dropdowns) and inner modals inside fixed backdrops, keep the left side menu displayed when focusing frames with smooth snap focus, add `diatomic status` for a local readout of connected agents and loaded workspace state, and add `diatomic doctor --fix`.

## 0.11.0

### Patch Changes

- 3a2d310: Support multiple model providers in `diatomic login`, `~/.config/diatomic/config.json`, and `diatomic` chat: Claude (Anthropic), OpenRouter, OpenAI, Google Gemini, and custom OpenAI-compatible endpoints via a new streaming `OpenAICompatibleProvider` (ALL-176).
- f0d1b47: Security hardening across the hosted Cloudflare MCP Worker, MCP App view, brand URL fetcher, and local preview server: enforce request body size limits, POST-only `/mcp`, security headers, and CPU limits on Cloudflare Workers; add a strict CSP meta tag and surface color validation to the MCP App view; block SSRF to private/loopback/metadata IPs with redirect validation, timeouts, and download size caps in `studyBrandSource`; and enforce `Sec-Fetch-Site` + `X-Content-Type-Options: nosniff` in the preview server.

## 0.10.0

### Minor Changes

- a8aaea0: Export components as React, preview `component_render` results inside Claude and ChatGPT, and make generated colors pass the accessibility checks for any brand color (ALL-140).

### Patch Changes

- 9db3531: Move the Light / Dark and Desktop / Tablet / Mobile preview toggles into the right-hand audit panel as per-frame controls for both pages and components (defaulting each frame's theme to the top-bar interface theme unless overridden), and fix frame Light / Dark theme switching across class-based (`.dark`/`.light`), attribute-based (`data-theme`, `data-mode`, `data-color-scheme`, `data-bs-theme`, `data-mantine-color-scheme`), and `color-scheme` themes.

## 0.9.0

### Minor Changes

- Add brand guidelines engine (`studyBrandSource`, `inferBrand`, `saveBrand`, `loadBrand`, `checkBrandCompliance`), MCP tools (`brand_get`, `brand_study`, `brand_infer`, `brand_write`), `diatomic-brand-guidelines` harness skill, and dedicated styled Brand page (`/brand`) moving colour, typography, shape, spacing, and motion controls out of the default right sidemenu (ALL-153).
  
  Fix input-click component resize ratcheting in live frames, skip `@types/*` tsconfig path overrides, make global CSS loading non-fatal, and fix Svelte 5.61+ `invalid_bundler_config` preview crashes by resolving `svelte/internal/init-operations` under the `browser` condition and preserving side-effect-only Svelte runtime imports.

## 0.8.0

### Minor Changes

- d09b103: Show live agent connection/busy status in the preview ask box, add `POST /api/prompt` and `/events` `status` updates on `PreviewServer`, and connect the `diatomic` interactive chat agent so users can prompt or steer directly from the preview UI (falling back to copying prompts when offline).

### Patch Changes

- 6200f40: Fix preview component overlap and side-menu focus behavior: collapse the left side menu when focusing a frame, re-fit live frames after async resize, save only the dragged frame instead of freezing all frames at placeholder sizes, resolve overlapping frame positions in `place()`, prevent `.frame-title` overlap at low zoom, and keep `.side` and `.stepper` responsive without scrolling `.canvas`.
- b4e18f3: Show starter components only when no renderable components were found in the project (across React, Vue, Svelte, Solid, and Preact), and prune untouched starter specs on re-setup or import while keeping edited specs.

## 0.7.0

### Minor Changes

- 49d8399: The preview's main screen is redesigned. A frames panel on the left lists your pages and components with search (⌘K) and problem counts. An audit panel on the right shows the selected frame's checks, its comments, a box that copies a prompt for your agent, and "Tweak by hand" for the old inspector controls. A stepper at the bottom moves between frames (← →), and `[` and `]` hide the two panels. You can now also comment on your project's own components.

## 0.6.0

### Minor Changes

- 98de547: `component_data` tool: works out what a component or page needs from the app's source (props, route params, query values, data sources and how the app renders it) and drafts an example for `component_examples_save`.
- 87bfd98: New entry points for hosts without Node.js or Vite: `@diatomic-app/design/core` (spec, theme, renderer, accessibility checks, export), `@diatomic-app/agent/design-tools` (the stateless design tools) and `@diatomic-app/cli/mcp-core` (the MCP server without a transport). `createDiatomicMcpServer` takes `instructions`.
- 41412fc: Rule sets: stricter accessibility thresholds as JSON in `diatomic/rules/`, used by the spec checks, `component_check` and live frames' contrast check. They can only tighten WCAG AA.
- 98de547: Component specs carry a `specVersion` (now 1). Specs saved without one read as version 1, and a spec from a newer Diatomic is refused with a message to update instead of being misread.

### Patch Changes

- 3548893: Preview frames now follow their content when you interact with it. Opening an accordion, a menu or a dialog grows the frame, and closing it shrinks the frame back, even when you open and close it quickly. Menus, popovers and dialogs drawn in a portal now count toward the frame's size, so they're no longer cut off. Frames ease to their new size, neighbouring frames slide out of the way, and the canvas pans or zooms out to keep the frame you're using in view. All of this respects reduced motion.
