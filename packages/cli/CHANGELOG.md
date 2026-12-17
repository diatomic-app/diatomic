# @diatomic-app/cli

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
