# Agent configuration for Diatomic

## Package manager

- Primary package manager: **pnpm**
- Do not use npm or yarn. If `package-lock.json` or `yarn.lock` appear, remove them and run `pnpm install`.

## Checks

Run these in order before committing:

1. `pnpm exec biome check --write .`
2. `pnpm typecheck`
3. `pnpm test`

Visual changes also need a manual screenshot check of the live preview.

## Protected paths

- Do not edit `.env` files.
- Do not force-push to `main`.
- Do not delete migration files or `diatomic/components/*.json` without asking.

## Risk overrides

| Area | Default level | Reason |
|---|---|---|
| Docs | low | Generated site, no runtime impact |
| Design rules | low | Tested, isolated |
| Live preview rendering | medium | Affects how every project renders |
| CLI / MCP surface | medium | Public contract |
| Workspace file format changes | high | Breaks existing `diatomic/` workspaces |

## Decisions

Architectural decisions live in `docs/decisions/` and `CHANGELOG.md`. Read them before reversing a choice.

## Useful commands

- Start preview: `diatomic preview`
- Run one package's tests: `pnpm --filter @diatomic-app/design test`
- Build everything: `pnpm build`
