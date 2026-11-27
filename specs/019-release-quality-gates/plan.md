# Implementation Plan: Release packaging and quality gates

**Branch**: `019-release-quality-gates` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

## Summary

Make the package installable with `npx`, add CI that checks every §8 target, and add a repeatable benchmark and labelled-set scoring. Reuse `src/benchmark.js` (`runRepositoryBenchmark`, `evaluateLabels`) and the existing `benchmarks/labelled-symbols.json`.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+ (D-25; coverage gate needs 22.8+)
**Dependencies**: none new
**Depends on**: every earlier spec. Packaging and CI (Phases 1 and 2) can start once spec 010 provides `src/cli.js`. Benchmarks need specs 011 to 016.
**Verification**: `npm test`, `npm run test:coverage`, `npm run bench -- --scale 1000`, `npm run bench:quality`

## Decisions

1. `npm test` runs `scripts/run-tests.js`, which lists `test/*.test.js`. This avoids running fixture code and works the same on Windows.
2. Coverage uses Node's built-in coverage (`--experimental-test-coverage` with `--test-coverage-lines`), not c8, to keep zero new dependencies. The flags need Node 22.8, so the coverage job runs on Node 22 only.
3. Offline is checked by a preload that throws on non-loopback connections, not by a container without network. It runs the same on every OS and names the host that was hit.
4. Benchmarks generate their repo from a seed instead of committing 10k files.
5. PRs run the 1k scale; the 10k run is scheduled weekly and on demand, because it takes minutes.
6. Quality sets are JSON, one per problem, with a `reviewStatus`. A release needs every set reviewed by a person. Agents can draft cases but never mark them reviewed.
7. Only finding precision, candidate precision and recall, impact recall and precision (D-26), and context relevance and false inclusion are gated, because only those have targets. Requirement → code and requirement → test are reported.
8. Release publishes with npm provenance from GitHub Actions.

## Affected Files

- `package.json` per [contracts/package-json.md](contracts/package-json.md)
- `LICENSE` (done by main session)
- New `bin/speccraft.js` if spec 010 has not created it; else only the Node version check
- New `src/index.js`
- New `scripts/run-tests.js`
- New `test/support/block-network.js`, `test/block-network.test.js`, `test/package.test.js`
- New `.github/workflows/ci.yml`, `.github/workflows/release.yml`
- New `benchmarks/generate-fixture.js`, `benchmarks/run.js`, `benchmarks/score.js`, `benchmarks/adapters.js`
- New `benchmarks/labelled/*.json` (8 files)
- Keep `benchmarks/labelled-symbols.json` and `src/benchmark.js` exports unchanged
- New `CHANGELOG.md`, `docs/releasing.md`
- `.gitignore`: add `benchmarks/.generated/`, `benchmarks/results/*.json`, `!benchmarks/results/baseline-*.json`, `*.tgz`
- `README.md`: install section with `npx speccraft`

## Test Plan

Named tests are in [tasks.md](tasks.md). The CI workflows are checked by running them; `test/package.test.js` checks `package.json` fields and the `npm pack --dry-run --json` file list locally.

## Risks

- Node `>=22`, CI on 22 and 24 (decision D-25; Node 20 reached end of life on 2026-04-30).
- 10k-file timings on shared CI runners vary. Results record the environment; a single miss is re-run once before it counts.
- `--experimental-test-coverage` may change flags between Node versions. `scripts/run-tests.js` is the only place to update.
