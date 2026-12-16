# Implementation Plan: Impact analysis and incremental sync

**Branch**: `016-impact-incremental-sync` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

## Summary

Add `src/scan-cache.js` (cache file, incremental scan, caching parser registry) and `src/impact.js` (impact and trace). Give `scanRepository` options and a `truncated` flag. Make spec 014's `sync` incremental. Add `impact` and `trace` to the service, the `impact` and `trace` CLI commands, and the `spec-impact` and `spec-trace` MCP tools. Reuse `src/path-guard.js` from spec 009.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+ (D-25)
**Dependencies**: none new
**Compatibility**: `scanRepository(root)` with no options behaves as now except the cap is 10,000 and the result has `truncated`. `buildCodeGraph`, `detectDrift` and `traverseKnowledgeGraph` keep their signatures. `calculateImpact` in `src/spec-model.js` stays for the demo app (`src/app.js` line 80).
**Verification**: `npm test`, `git diff --check`

## Decisions

1. Impact includes proposed items and links, unlike context (spec 015). A reviewer wants to see possible effects, and each entry says when a proposed link carries it.
2. Changed paths for `--changed` come from the scan cache, not Git. This works without Git and matches what sync last saw. Git-based change detection can come later as another source kind.
3. Reuse `detectDrift` by wrapping cache entries as `{ scan: { files: [{ path, hash }] } }`. No new diff code.
4. Cache parse results, not file content. The cache stays small and holds no secrets beyond symbol names.
5. A size or time change leads to a hash check; only a hash change leads to a parse. Time alone is not trusted after a checkout.
6. `buildCodeGraph` gets cached results through a wrapping registry, so its code does not change.
7. Raising the cap from 2,000 to 10,000 changes default behavior for large repos. It is reported in the changelog. The 1 GB RSS limit in product scope §8 is checked by the spec 019 bench.
8. Impact gates are recall ≥ 0.80 and precision ≥ 0.70 (product scope §8, the targets table; decision D-26).

## Affected Files

- `src/repository-platform.js`: `scanRepository(root, { maxFiles = 10_000, maxFileBytes = 512_000, paths } = {})`, `truncated` in the result, export `DEFAULT_SCAN_SETTINGS` and `walkSourceFiles(root, { paths })` (the existing walk, now exported for the cache)
- New `src/scan-cache.js`: as in [data-model.md](data-model.md) section "Caching registry"
- New `src/impact.js`: `impactFromItem`, `impactFromPaths`, `startNodesForPaths`, `mergeTraversals`, `buildImpactReport`, `trace`
- Reused `src/path-guard.js` (spec 009 task T003): `resolveInsideRoot` for every path input
- `src/spec-service.js`: incremental `sync`, `impact`, `trace`
- CLI command table (spec 010): `impact`
- MCP registry: `spec-impact`, `spec-trace`
- New `test/scan-cache.test.js`, `test/impact.test.js`; one new case in `test/path-guard.test.js`; update `test/repository-platform.test.js` (or the test that covers the scanner) for options and `truncated`
- New `benchmarks/labelled/change-impact.json`
- `docs/user-guide.md`: impact, `--changed`, cache, scan settings
- `CHANGELOG.md` (spec 019): the new default cap

## Function signatures

```js
// src/impact.js
export function startNodesForPaths(codeGraph, drift, links) // → string[] of code: ids
export async function impactFromItem(ctx, id)
export async function impactFromPaths(ctx, paths, { computedFrom })
export function mergeTraversals(results) // shortest path per id, ties by link ids
export function buildImpactReport({ source, traversal, ctx }) // → ImpactReport
export function trace(ctx, id, { depth = 3 }) // → TraceResult

// src/spec-service.js
async sync({ paths, full = false, dryRun = false, idempotencyKey })
async impact({ id, paths, changed })
async trace(id, { depth = 3 } = {})
```

`ctx` holds the spec graph (approved and proposed), the code graph, items by ID, links, changesets and revisions.

## Test Plan

- Scanner tests for options, cap and `truncated`.
- Cache tests that count parser calls through a spy registry.
- Impact tests on the fixture for each input form and each error.
- Labelled recall and precision run in the spec 019 bench; timing too.
