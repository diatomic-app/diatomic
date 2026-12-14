# Changesets

Every pull request that changes a published package (`packages/*`) adds a changeset:

```sh
pnpm changeset
```

Pick the packages, the bump (`patch` for fixes, `minor` for features and, before 1.0, for
breaking changes to experimental APIs) and write one line for the changelog. A pull request
that changes nothing a user can see adds an empty one with `pnpm changeset --empty`.

CI fails a pull request that changes `packages/*` without a changeset. To release,
`pnpm version-packages` turns the changesets into package versions and changelogs (all
packages share one version), then `pnpm release` publishes. See
[docs: Stability](https://doc.diatomic.app/stability) for which APIs are stable.
