# Diatomic

[diatomic.app](https://diatomic.app)

**A design harness.** Describe a UI idea, by text or (later) voice, and Diatomic renders it from a rule-based design system, checks it for accessibility problems, pins those problems to the canvas, and exports the result as a design library.

Diatomic is to design what a coding agent harness is to code.

**Why "Diatomic"?** A diatomic molecule is a pair of atoms. Here that pair is you and the agent, designing together. Atoms are also the smallest unit in atomic design, and that's where every Diatomic design starts.

> **Status: pre-alpha.** Nothing is published yet. APIs will change. See [CHANGELOG.md](CHANGELOG.md).

## Try it

The first piece that runs is the agent itself: a terminal chat with Claude that can read, write and edit files, run commands, and pull spacing and type scales from the rule engine. The design tools (render, validate, export) come next.

You need Node.js 22 or newer, pnpm 10 (`corepack enable`), and Anthropic credentials.

```sh
git clone https://github.com/diatomic-app/diatomic.git
cd diatomic
pnpm install && pnpm build

alias diatomic="node $PWD/packages/cli/dist/main.js"

cd ~/some/project
diatomic                      # first run asks for an Anthropic API key, then chats here
diatomic -p "what does this project do?"   # one prompt, then exit
```

Once it's on npm, installing will be one command: `npm install -g @diatomic-app/cli`, or `npx @diatomic-app/cli` without installing.

On first run Diatomic walks you through creating an Anthropic API key and saves it so only your user account can read it (`diatomic logout` removes it). An `ANTHROPIC_API_KEY` in the environment, or an `ant auth login` profile, works too.

Diatomic asks before it writes a file or runs a command; answer `y`, `n`, or `a` to allow that tool for the rest of the session. `--yolo` skips the questions. File tools stay inside the folder you start in unless you pass `--allow-outside-cwd`. While the agent works, type to steer it; Ctrl+C stops the current step. `diatomic --help` lists the options, including `--model` and `--effort`.

It uses Claude Opus 5.5 at high effort by default, which is billed to your Anthropic account. Every run prints its token count.

### Use Diatomic's tools from Claude Code

`diatomic mcp` serves Diatomic's tools over MCP (stdio), so Claude Code and other MCP clients can call them. It needs no Anthropic credentials, since the client brings its own model. After building:

```sh
claude mcp add diatomic -- node /path/to/diatomic/packages/cli/dist/main.js mcp
claude mcp list               # diatomic should show "Connected"
```

Codex works the same way: `codex mcp add diatomic -- node /path/to/diatomic/packages/cli/dist/main.js mcp`.

For remote clients, `diatomic mcp --http` serves the design tools over MCP's Streamable HTTP transport at `/mcp` (default port 3333, `GET /healthz` for health checks). File and shell tools are never served over HTTP. Every tool carries the `title`, `readOnlyHint`, `destructiveHint` and `openWorldHint` annotations that Claude's and OpenAI's app directories require.

Then ask Claude Code something like "use the diatomic design_scale tool for a 4px grid with 16px body text at a 1.25 ratio". By default only the design tools are served (`design_scale` for now). Add `--with-file-tools` to also serve `read`, `write`, `edit` and `bash`, which Claude Code doesn't need because it has its own.

## Core idea

The model picks from a vocabulary, and the engine guarantees the result. The model writes specs ("primary button, medium, with icon"), never raw values like hex codes or pixel padding. A deterministic renderer turns specs into UI.

1. **Rules** are generators, not values: seed color → color roles, base unit → spacing scale, ratio → type scale.
2. **Primitives** (box, text, icon, surface) are limited to tokens.
3. **Components** are described as anatomy: parts, variants, states, constraints and accessibility needs.
4. **Patterns** (forms, cards, empty states, navigation) compose components.

## What's in the harness

- **Context:** the rule system and component specs.
- **Tools:** write a spec, render it, screenshot it, adjust parameters.
- **Verification:** an accessibility validator (4.5:1 text contrast, 3:1 UI contrast, 24×24 targets, focus states, labels) plus a visual check.
- **Human in the loop:** prompts and click-to-comment pinned to elements.
- **Output:** tokens as DTCG JSON, components as React and CSS, and a docs page.
- **MCP server:** so coding agents can use the same tools.

## Repository layout

This is a pnpm monorepo. Packages live under `packages/` and publish under the `@diatomic-app` npm scope. `rules`, `agent`, `mcp` and `cli` exist so far; the rest are planned:

| Package | Purpose |
| --- | --- |
| `packages/rules` | Rule engine: parameters → tokens (spacing and type scales so far) |
| `packages/spec` | Spec format and schema |
| `packages/render` | Spec → HTML/CSS renderer |
| `packages/validate` | Accessibility validator |
| `packages/agent` | Agent loop, model providers and tools |
| `packages/cli` | The `diatomic` command |
| `packages/mcp` | MCP server: Diatomic's tools for Claude Code and other MCP clients |
| `packages/app` | Local app (Vite web app first) |

## Open source, and what isn't here

Diatomic's harness is free and MIT-licensed. Any future hosted or paid service will live in a separate repository and will not change the license of the code here. See [docs/open-core.md](docs/open-core.md) for where the line is.

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. **Open an issue before you open a pull request.** By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems as described in [SECURITY.md](SECURITY.md).

## Credits

Diatomic's agent loop is adapted from [pi](https://github.com/badlogic/pi-mono) by Mario Zechner, used under the MIT license. Its copyright notice is in [packages/agent/NOTICE](packages/agent/NOTICE). Thank you, pi.

## License

[MIT](LICENSE)
