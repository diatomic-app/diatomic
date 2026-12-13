# What's open, and what isn't

Diatomic's harness is free and open source under the [MIT License](../LICENSE). A hosted or paid service may come later. This page sets the boundary now so the open code never has to be relicensed.

## In this repository (MIT, forever)

Everything you need to run Diatomic yourself:

- Rule engine, spec format and renderer
- Accessibility validator
- Agent loop, model providers and tools
- CLI and MCP server
- Local app and live component preview
- Token, component and docs export

If a feature works on your own machine with your own model key, it belongs here.

## Not in this repository

A future hosted service would live in a separate, private repository. It could include:

- Hosted accounts, sign-in and billing
- Team workspaces, sharing and sync across machines
- Managed model access (no API key needed)

## Rules we hold ourselves to

1. **No relicensing.** Code released here under MIT stays MIT.
2. **One direction only.** Code in this repository never imports from private code. The hosted service builds on the published `@diatomic-app/*` packages, like anyone else could.
3. **No crippleware.** We won't move a working open feature behind a paywall or leave it broken on purpose.
4. **Inbound = outbound.** Contributions are accepted under the MIT License, the same license the project uses. There is no contributor license agreement (CLA).
