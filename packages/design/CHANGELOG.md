# @diatomic-app/design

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
