# @diatomic-app/agent

## 0.8.0

### Patch Changes

- Updated dependencies [d09b103]
- Updated dependencies [6200f40]
- Updated dependencies [b4e18f3]
  - @diatomic-app/design@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [49d8399]
  - @diatomic-app/design@0.7.0

## 0.6.0

### Minor Changes

- 98de547: `component_data` tool: works out what a component or page needs from the app's source (props, route params, query values, data sources and how the app renders it) and drafts an example for `component_examples_save`.
- 87bfd98: New entry points for hosts without Node.js or Vite: `@diatomic-app/design/core` (spec, theme, renderer, accessibility checks, export), `@diatomic-app/agent/design-tools` (the stateless design tools) and `@diatomic-app/cli/mcp-core` (the MCP server without a transport). `createDiatomicMcpServer` takes `instructions`.
- 41412fc: Rule sets: stricter accessibility thresholds as JSON in `diatomic/rules/`, used by the spec checks, `component_check` and live frames' contrast check. They can only tighten WCAG AA.

### Patch Changes

- Updated dependencies [98de547]
- Updated dependencies [87bfd98]
- Updated dependencies [3548893]
- Updated dependencies [41412fc]
- Updated dependencies [98de547]
  - @diatomic-app/design@0.6.0
