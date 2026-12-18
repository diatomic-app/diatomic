# Diatomic

You and the agent, a pair of atoms. Diatomic is a design harness for designers and developers: chat with Claude in your terminal, and give Claude Code, Codex or Claude Desktop Diatomic's design tools over MCP.

> Pre-alpha: expect breaking changes.

## Install

```sh
npm install -g @diatomic-app/cli
diatomic login    # paste an Anthropic API key, once
diatomic          # chat in the current folder
diatomic preview  # see your components, every variant and state, live in the browser
```

Or run it without installing: `npx @diatomic-app/cli`.

## Use Diatomic's tools in other apps

In your project's folder, `diatomic setup` connects Claude Code, Codex, OpenCode, Gemini CLI and Pi. By hand:

```sh
claude mcp add diatomic -- npx -y @diatomic-app/cli mcp   # Claude Code
codex mcp add diatomic -- npx -y @diatomic-app/cli mcp    # Codex
gemini mcp add diatomic npx -- -y @diatomic-app/cli mcp   # Gemini CLI
pi mcp add diatomic -- npx -y @diatomic-app/cli mcp       # Pi
```

`diatomic mcp --http` serves the same tools over Streamable HTTP for remote clients.

See [diatomic.app](https://diatomic.app) and the [repository](https://github.com/diatomic-app/diatomic) for more.

## License

MIT. The agent loop is adapted from [pi](https://github.com/badlogic/pi-mono) (MIT).
