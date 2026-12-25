# Diatomic

[![npm downloads](https://img.shields.io/npm/dm/@diatomic-app/cli)](https://www.npmjs.com/package/@diatomic-app/cli)

A design-driven coding agent and live component preview for frontend projects.

Diatomic brings visual editing, live component previews, and design awareness to coding agents — both in its own CLI/chat and via MCP in **Claude Code**, **Codex**, **OpenCode**, **Gemini CLI**, **Antigravity**, and **Pi**.

Docs: [doc.diatomic.app](https://doc.diatomic.app)

---

## Quick start

```bash
# Install the MCP server, skills, and project setup in one pass
npx @diatomic-app/cli setup

# Or install the CLI globally with Homebrew (macOS & Linux)
brew install diatomic-app/tap/diatomic
```

`setup` configures your agent's MCP entry (`claude`, `codex`, `opencode`, `gemini`, `antigravity`, or `pi`), installs skills, and runs `diatomic init` to inspect your repo and generate `diatomic/`.

### Common CLI commands

| Command | Purpose |
|---|---|
| `diatomic preview` | Start the live component preview canvas in your browser |
| `diatomic login [provider]` | Configure credentials (`claude`, `openrouter`, `openai`, `gemini`, `custom`) |
| `diatomic status` | Show connected agents, loaded workspace files, and active config |
| `diatomic doctor [--fix]` | Check environment, MCP wiring, and project health (`--fix` repairs issues) |
| `diatomic mcp [--http]` | Run the Diatomic MCP server (stdio by default, or HTTP) |
| `diatomic` | Start Diatomic's interactive terminal chat |

See the full CLI reference at [doc.diatomic.app/cli](https://doc.diatomic.app/cli).

---

## Live component preview

`diatomic preview` renders your components live in the browser across **React, Vue, Svelte, Solid, and Preact** with zero extra build config:

- **Select (`V`) & Comment (`C`)** — Click any component or subcomponent on the canvas to target it for your agent, or drop pinned comments with optional **voice dictation / TTS**.
- **Per-frame controls** — Toggle Light/Dark mode and Desktop/Tablet/Mobile viewports independently per frame.
- **Built-in agent bar** — Prompt local agents directly from the preview with `Auto`/`Ask` approval modes and one-click undo.
- **Brand page** — Inspect and edit `diatomic/brand.md` tokens, typography, and palettes visually.

To pass props or mock context for a component, export stories from `diatomic/preview.tsx`:

```tsx
export const Button = [
  { name: "Primary", props: { label: "Save", variant: "primary" } },
  { name: "Disabled", props: { label: "Save", disabled: true } },
];
```

More at [doc.diatomic.app/preview](https://doc.diatomic.app/preview).

---

## MCP tools

Any MCP client can connect to `diatomic mcp` (or `diatomic mcp --http`) to inspect components, read canvas selections, and apply targeted edits:

- `component_show` / `selection_get` — Inspect rendered components and read what the user selected or commented on in the preview.
- `source_change` — Propose and apply scoped edits to component source files.
- `brand_*` — Read and update `diatomic/brand.md` design guidelines and tokens.

Full tool reference: [doc.diatomic.app/mcp](https://doc.diatomic.app/mcp) · [doc.diatomic.app/tools](https://doc.diatomic.app/tools).

---

## Development

```bash
pnpm install
pnpm build
pnpm test
```

### Repository layout

```
packages/
  cli/       @diatomic-app/cli — CLI, terminal chat, setup, doctor, status
  mcp/       @diatomic-app/mcp — MCP server and tool handlers
  preview/   @diatomic-app/preview — Browser preview server & UI
  design/    @diatomic-app/design — Design rules, brand parsing, component metadata
  agent/     @diatomic-app/agent — Agent loop, multi-provider LLM client, tools
apps/
  docs/      Documentation site (doc.diatomic.app)
```

### Releasing

Releases use [Changesets](https://github.com/changesets/changesets) and npm OIDC trusted publishing:

1. Add a changeset (`pnpm changeset`) or run `pnpm version-packages` to bump versions and update `CHANGELOG.md`.
2. Merge to `main`, then trigger **Actions → Release → Run workflow** with `publish` checked.

---

## Open source, contributing & license

- **Open core:** See [docs/open-core.md](docs/open-core.md) for what lives in this repository vs. hosted services.
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md).
- **Credits:** Agent runtime and provider primitives build on [pi-mono](https://github.com/badlogic/pi-mono) (see [packages/agent/NOTICE](packages/agent/NOTICE)).
- **License:** [MIT](LICENSE)
