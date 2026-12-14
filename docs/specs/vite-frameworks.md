# Spec: live preview on Vite, for the major frameworks

## Problem Statement

The live preview renders only React components. Vue and Svelte components are found and listed, but not rendered, and the preview's header doesn't say which project or branch it shows.

## Solution

Move live rendering from esbuild to Vite, behind one framework adapter per framework, and render React, Vue 3, Svelte 4 and 5, Solid and Preact components and pages from source. Show the project name and git branch in the preview header.

## User Stories

1. As a developer, I want the preview header to name the project and branch, so that I know what I'm looking at.
2. As a Vue developer, I want my `.vue` components rendered in their variants, so that I can design with them.
3. As a Svelte developer, I want my `.svelte` components rendered, on Svelte 4 or 5.
4. As a Solid or Preact developer, I want my `.tsx` components rendered with my framework, not React.
5. As a Nuxt or SvelteKit developer, I want my pages rendered whole, like Next.js pages are today.
6. As a developer, I want frames to update in place when I edit a component.
7. As a developer, I want the agent to know my framework, so that it writes components in it.
8. As a developer, I want a component that imports router or app modules to render, or say clearly why not.
9. As a developer, I want a missing `sass` or `less` to give a clear message, not a stack trace.
10. As a developer, I want the preview to exit cleanly with no hanging process.

## Implementation Decisions

- One `FrameworkAdapter` per framework: detection, scanning, the Vite plugin to use, and the frame's mount code.
- The project's framework comes from its `package.json` dependencies, so `.tsx` files go to React, Solid or Preact correctly.
- The parts of the frame that don't depend on the framework (size, contrast check, findings, messages to the canvas) live in one shared module.
- Vite runs inside the preview server as middleware, rooted at the project. Its cache lives in the OS temp folder, never the project.
- Vite and the framework plugins ship with Diatomic; the framework compilers (`vue`, `svelte`, …) come from the project.
- The project's `vite.config` is not loaded. Path aliases come from `tsconfig`.
- Common framework modules (`next/navigation`, `#imports`, `$app/*`) are stubbed so isolated components render.
- esbuild, the PostCSS builder and the custom file watcher are removed once React runs on Vite.
- `project_context` and `project_scan` report the detected framework.

## Testing Decisions

- Test through the highest seams: `scanProject`, the adapter registry, and the preview server's HTTP responses.
- One fixture project per framework in the tests.

## Tickets

| # | Ticket | Blocked by |
| --- | --- | --- |
| 0 | Preview header: project and branch | None |
| 1 | Adapter seam and framework detection | None |
| 2 | Vite core and React | 1 |
| 3 | Vue 3 and Nuxt pages | 2 |
| 4 | Svelte 4 and 5, and SvelteKit pages | 2 |
| 5 | Solid and Preact | 2 |
| 6 | Docs and changelog | 0, 3, 4, 5 |

## Decisions made while building

- Frames are served by Vite on their own local port, not inside the preview server: Vite keeps its default CORS and host checks, so other websites can't read the project's source, and frames can't reach the canvas's write API.
- Svelte 5 only: Vite 8's Svelte plugin needs Svelte 5.46 or newer. Svelte 4 syntax still works on Svelte 5; a project on Svelte 4 is told so.
- Solid 1 only, until Solid 2's Vite plugin leaves prerelease.
- One JSX framework per project (React, Solid or Preact, the one most components use): their compilers all claim `.tsx`. Components of another JSX framework say so.
- Preact runs through `preact/compat`, with the React frame runtime.
- Nuxt's auto-imports are set as globals in Nuxt frames, and its auto-registered components are registered from `components/`.
- The frame's own error endpoint (`/__diatomic/error`) gives a module's compile error, since Vite doesn't answer a failed module with its error in middleware mode.

## Status

All tickets shipped: 0 `f21ebaf`, focus fix `e571edb`, 1 `b3a4b88`, 2 `73fb6bd`, 3 `1480c59`, 4 `6f334dc`, 5 `3892f85`, 6 (this commit).

## Out of Scope

- Angular (a later release).
- Generating framework component code in `design_export`; it stays DTCG and CSS.
- Vue 2.
