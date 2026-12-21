# @diatomic-app/cli

## 0.12.1

### Patch Changes

- Updated dependencies [55f2361]
- Updated dependencies [4138f89]
  - @diatomic-app/agent@0.12.1
  - @diatomic-app/design@0.12.1

## 0.12.0

### Minor Changes

- 3d5ea99: Add persistent chat history and working indicators across both the terminal chat and live preview right panel, relax `looksLikeApiKey()` from brittle provider prefix regexes to header-injection/length validation, and unwrap JSON-array HTTP error bodies (such as Gemini's error format).
- 20b6477: Fix live preview frame resizing for left/top-overflowing popovers (like right-aligned dropdowns) and inner modals inside fixed backdrops, keep the left side menu displayed when focusing frames with smooth snap focus, add `diatomic status` for a local readout of connected agents and loaded workspace state, and add `diatomic doctor --fix`.

### Patch Changes

- Updated dependencies [3d5ea99]
- Updated dependencies [20b6477]
  - @diatomic-app/design@0.12.0
  - @diatomic-app/agent@0.12.0

## 0.11.0

### Minor Changes

- 3a2d310: Support multiple model providers in `diatomic login`, `~/.config/diatomic/config.json`, and `diatomic` chat: Claude (Anthropic), OpenRouter, OpenAI, Google Gemini, and custom OpenAI-compatible endpoints via a new streaming `OpenAICompatibleProvider` (ALL-176).

### Patch Changes

- f0d1b47: Security hardening across the hosted Cloudflare MCP Worker, MCP App view, brand URL fetcher, and local preview server: enforce request body size limits, POST-only `/mcp`, security headers, and CPU limits on Cloudflare Workers; add a strict CSP meta tag and surface color validation to the MCP App view; block SSRF to private/loopback/metadata IPs with redirect validation, timeouts, and download size caps in `studyBrandSource`; and enforce `Sec-Fetch-Site` + `X-Content-Type-Options: nosniff` in the preview server.
- Updated dependencies [3a2d310]
- Updated dependencies [f0d1b47]
  - @diatomic-app/agent@0.11.0
  - @diatomic-app/design@0.11.0

## 0.10.0

### Minor Changes

- e206c7d: Set up Gemini CLI and Pi with `diatomic setup`, and give every agent Diatomic's skills (ALL-174).
- a8aaea0: Export components as React, preview `component_render` results inside Claude and ChatGPT, and make generated colors pass the accessibility checks for any brand color (ALL-140).

### Patch Changes

- 9db3531: Move the Light / Dark and Desktop / Tablet / Mobile preview toggles into the right-hand audit panel as per-frame controls for both pages and components (defaulting each frame's theme to the top-bar interface theme unless overridden), and fix frame Light / Dark theme switching across class-based (`.dark`/`.light`), attribute-based (`data-theme`, `data-mode`, `data-color-scheme`, `data-bs-theme`, `data-mantine-color-scheme`), and `color-scheme` themes.
- Updated dependencies [9db3531]
- Updated dependencies [a8aaea0]
  - @diatomic-app/design@0.10.0
  - @diatomic-app/agent@0.10.0

## 0.9.0

### Minor Changes

- Add brand guidelines engine (`studyBrandSource`, `inferBrand`, `saveBrand`, `loadBrand`, `checkBrandCompliance`), MCP tools (`brand_get`, `brand_study`, `brand_infer`, `brand_write`), `diatomic-brand-guidelines` harness skill, and dedicated styled Brand page (`/brand`) moving colour, typography, shape, spacing, and motion controls out of the default right sidemenu (ALL-153).
  
  Fix input-click component resize ratcheting in live frames, skip `@types/*` tsconfig path overrides, make global CSS loading non-fatal, and fix Svelte 5.61+ `invalid_bundler_config` preview crashes by resolving `svelte/internal/init-operations` under the `browser` condition and preserving side-effect-only Svelte runtime imports.

### Patch Changes

- Updated dependencies
  - @diatomic-app/design@0.9.0
  - @diatomic-app/agent@0.9.0

## 0.8.0

### Minor Changes

- d09b103: Show live agent connection/busy status in the preview ask box, add `POST /api/prompt` and `/events` `status` updates on `PreviewServer`, and connect the `diatomic` interactive chat agent so users can prompt or steer directly from the preview UI (falling back to copying prompts when offline).

### Patch Changes

- Updated dependencies [d09b103]
- Updated dependencies [6200f40]
- Updated dependencies [b4e18f3]
  - @diatomic-app/design@0.8.0
  - @diatomic-app/agent@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [49d8399]
  - @diatomic-app/design@0.7.0
  - @diatomic-app/agent@0.7.0

## 0.6.0

### Minor Changes

- 98de547: `component_data` tool: works out what a component or page needs from the app's source (props, route params, query values, data sources and how the app renders it) and drafts an example for `component_examples_save`.
- 87bfd98: New entry points for hosts without Node.js or Vite: `@diatomic-app/design/core` (spec, theme, renderer, accessibility checks, export), `@diatomic-app/agent/design-tools` (the stateless design tools) and `@diatomic-app/cli/mcp-core` (the MCP server without a transport). `createDiatomicMcpServer` takes `instructions`.

### Patch Changes

- 0750c9f: `diatomic setup` points agents at the installer's `diatomic` command (`DIATOMIC_LAUNCHER`) instead of npx, so it works when Node.js came with the installer and isn't on the PATH.
- Updated dependencies [98de547]
- Updated dependencies [87bfd98]
- Updated dependencies [3548893]
- Updated dependencies [41412fc]
- Updated dependencies [98de547]
  - @diatomic-app/design@0.6.0
  - @diatomic-app/agent@0.6.0
