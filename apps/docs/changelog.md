<!--
  Your release notes, shown at doc.diatomic.app/changelog, newest first.

  Start each release with a level-2 heading: "## 0.6.0 · 2026-12-20". Under it, write what you
  like: why you made the release, what you're excited about, what's next. Markdown works:
  paragraphs, - lists, **bold**, *italic*, `code`, [links](https://example.com), > quotes and
  ``` code blocks. Comments like this one don't show on the page.

  The entries below were drafted from CHANGELOG.md as a starting point. Rewrite them in your own
  words.
-->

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
