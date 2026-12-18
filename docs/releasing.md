# Releasing SpecCraft

The steps for cutting a release. Copied from the [spec 019 release checklist](../specs/019-release-quality-gates/contracts/release-checklist.md); a maintainer ticks each line in the release PR description. The release workflow is [`.github/workflows/release.yml`](../.github/workflows/release.yml).
## Before the release PR

- [ ] The repository secret `NPM_TOKEN` holds an npm automation token that can publish the package. (First release only.)
- [ ] `npm view speccraft` checked. The name is ours or still free. If npm refuses it, publish as `spec-craft` with bin `speccraft` and update the README install line ([product scope](product-scope.md) D-28, npm package name). (First release only.)
- [ ] [`CHANGELOG.md`](../CHANGELOG.md) `Unreleased` section moved under the new version with today's date.
- [ ] `package.json` version bumped. Still `0.x` unless every AC-01 to AC-17 passes.
- [ ] README install and quickstart commands run as written on a clean machine.

## Gates (CI must be green)

- [ ] `test` on 3 OSes × Node 22 and 24.
- [ ] `coverage` ≥ 85% lines of `src/`.
- [ ] `offline` passes.
- [ ] Latest scheduled 10k `bench` passes. Link the results artifact.
- [ ] `npm run bench:quality -- --release` passes. Every labelled set is `reviewed` by a named human.

## Manual

- [ ] Review UI walk-through and axe check from [spec 018 quickstart](../specs/018-web-review-ui/quickstart.md), the browser review steps, done. Result recorded.
- [ ] MCP server tested from one agent client by hand (`claude mcp add speccraft -- npx speccraft mcp`).
- [ ] `npm pack` output listed and checked: no `test/`, `specs/`, `docs/`, `.spec/`, `.env`.

## Publish

- [ ] Tag `v<version>` pushed. Release workflow green.
- [ ] `npx speccraft@<version> --version` prints the version. This is the AC-17 check that the published package installs and runs; it is manual and not run in CI.
- [ ] GitHub release notes copied from `CHANGELOG.md`.
