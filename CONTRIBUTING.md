# Contributing to Diatomic

Thanks for wanting to help. Diatomic is maintained by a small team, so these rules exist to keep review time for work that moves the project forward.

## Issue first, then pull request

1. **Open an issue before writing code** for anything beyond a typo or a one-line fix. Describe the problem and the change you propose.
2. Wait for a maintainer to label it `accepted`. Pull requests without an accepted issue may be closed without review.
3. Keep a pull request to one change. Small PRs get reviewed first.

## AI-assisted contributions

You may use AI tools. You are responsible for every line you submit: you must have read it, run it, and be able to explain it. Say in the PR description which tools you used. Bulk, unreviewed, generated PRs will be closed.

## Development setup

You need Node.js 22 or newer and [pnpm](https://pnpm.io) 10 (`corepack enable` installs the right version).

```sh
pnpm install      # install dependencies
pnpm build        # build every package (run before typecheck: packages use each other's built types)
pnpm typecheck    # type-check every package
pnpm test         # run the tests (Vitest)
pnpm lint         # lint and format check (Biome)
pnpm format       # apply formatting fixes
```

Packages live in `packages/`, each published under the `@diatomic-app` npm scope. Tests sit next to the code as `*.test.ts`. CI runs lint, build, typecheck, test and a secret scan on every pull request.

## Pull request checklist

- [ ] Linked to an accepted issue
- [ ] Tests added or updated
- [ ] Build, tests and lint pass locally
- [ ] A changeset if `packages/*` changed (`pnpm changeset`, or `pnpm changeset --empty` for internal changes). CI checks this.
- [ ] User-facing changes are noted in `CHANGELOG.md` under **Unreleased**
- [ ] No secrets, tokens, private URLs or personal data in code, fixtures or history

## Stability and versioning

Diatomic is on `0.x`. Until 1.0, minor versions may break experimental APIs; every break is listed in [CHANGELOG.md](CHANGELOG.md). The APIs listed as **stable** on [Stability](https://doc.diatomic.app/stability) follow semver even before 1.0: a breaking change to one needs a major version, or for the spec format a new `specVersion` with a migration.

Releases use [Changesets](https://github.com/changesets/changesets). All `@diatomic-app/*` packages share one version. On `main`, the Release workflow keeps a "Version packages" pull request open that applies the pending changesets (`pnpm version-packages`: versions and each package's `CHANGELOG.md`). Before merging that pull request, add the release's entry to both `CHANGELOG.md` (`## [x.y.z] - YYYY-MM-DD`) and `apps/docs/changelog.md` (`## x.y.z · YYYY-MM-DD`); CI and publishing enforce this with `pnpm changelogs`. Merge it, then publish by running the Release workflow by hand with "publish" ticked: it publishes from CI with npm trusted publishing, so no npm token is stored. `pnpm release` still publishes from a maintainer's machine. After a release, `node scripts/homebrew-publish.mjs` generates `packaging/homebrew/diatomic.rb` (via `node scripts/homebrew-formula.mjs`) and pushes it to `Formula/diatomic.rb` in `diatomic-app/homebrew-tap`; the Release workflow also runs this automatically when `HOMEBREW_TAP_TOKEN` is configured.

The Claude plugin in `plugins/diatomic` runs an exact version of the CLI, and Claude's directory picks up changes to it from `main`. After each npm release, run `pnpm build && node scripts/plugin.mjs sync` on the released commit and merge the result: it moves the plugin to the new version and rewrites its skills from `packages/cli/src/commands/setup.ts`. Don't edit those skills or versions by hand, and don't sync before the version is on npm. CI runs `node scripts/plugin.mjs check`.

## Extensions and third-party code

Do not add dependencies that run network or shell access at install time. Extensions follow the [trust and sandboxing policy](docs/extensions.md): data before code, and code isolated with nothing granted by default.

## Quiet periods

Maintainers may close the issue tracker to new issues for a few days at a time to catch up. That's not personal.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
