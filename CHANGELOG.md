# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/) (with `0.x` breaking changes allowed in minor releases).

## [Unreleased]

### Added

- The hosted MCP server (`apps/mcp`): the four stateless design tools over Streamable HTTP at `/mcp` on Cloudflare Workers, with per-IP rate limiting, logs that hold no tool arguments or results, `/healthz` and OpenAI's domain challenge. Not deployed yet. New entry points `@diatomic-app/design/core`, `@diatomic-app/agent/design-tools` and `@diatomic-app/cli/mcp-core` let it run without Node.js or Vite (ALL-139).
- diatomic.app has a privacy policy, terms of service and a support page, linked from every page's footer. Directory listing text, a 512px icon with a transparent background and the OpenAI review set are in `docs/listing.md` (ALL-141).
- Rule sets: a team's stricter accessibility thresholds (text, large text and UI contrast, target size, required focus state) as JSON in `diatomic/rules/`. The strictest of each wins, and a rule set can only tighten WCAG AA, never loosen it. Spec checks, `component_check`, the problem count and live frames' contrast check use them. They are the first extension type under the new [extension policy](docs/extensions.md) (ALL-134).
- `component_data` tool: before saving examples, the agent reads what a component or page needs from the app's source (props and their types, route params and query values, fetches, query hooks, loaders, stores and data files) and the props the app passes where it renders it, following those props to the data files they come from. It returns a draft example filled from that data, and the `diatomic` skill tells agents to use it instead of guessing props (ALL-146).

### Changed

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
