# Feature Specification: Impact analysis and incremental sync

**Feature Branch**: `016-impact-incremental-sync`
**Created**: 2026-11-27
**Status**: Implemented 2026-12-16 apart from the labelled set and bench (spec 019); the MCP tools came with spec 011. See tasks.md
**Scope**: [product scope](../../docs/product-scope.md) capability 016; covers FR-014 and FR-015 of the Product Specification.

## Summary

`speccraft impact` answers "what does this change touch?". The input is an item ID, a list of changed paths, or `--changed`, which works out changed paths from the scan cache. The report lists affected items, links, tests and open changesets, each with the path of links that connects it to the change.

`speccraft sync` becomes incremental. A scan cache in `.spec/.cache/scan.json` keeps each file's hash and parse result. Only files whose size, time or hash changed are read and parsed again. The scan cap moves from the fixed 2,000 files in `src/repository-platform.js` to `settings.scan.maxFiles` in `project.json`, default 10,000, and a hit cap is reported instead of being silent.

`trace(id, { depth })` and the `spec-trace` MCP tool are added here because they use the same traversal.

## User Scenarios & Testing

### User Story 1 - See what a requirement change affects (Priority: P1)

A product owner plans to change REQ-0001 and wants to know which rules, workflows, APIs, code and tests depend on it.

**Independent Test**: `speccraft impact REQ-0001 --json` on the fixture lists RULE-0001, WF-0001, API-0001 and REQ-0004 in `affected` (REQ-0004 with `linkStatus: "proposed"`, through LINK-0005), `code:test/membership.test.js` in `tests`, and LINK-0001 to LINK-0005 and LINK-0007 in `links`. Each affected entry has a link path.

### User Story 2 - See what a code change affects (Priority: P1)

A developer edits `src/membership.js` and wants to know which approved requirements and tests to recheck.

**Independent Test**: `speccraft impact --paths src/membership.js` lists REQ-0001 as `direct` through LINK-0004, and API-0001, WF-0001, RULE-0001, REQ-0003 and REQ-0004 as `indirect` (REQ-0003 and REQ-0004 with `linkStatus: "proposed"`).

### User Story 3 - Work out changes without naming them (Priority: P1)

After a sync, a developer edits files and runs `speccraft impact --changed`. The changed paths come from comparing the working tree with the scan cache.

**Independent Test**: Sync, edit `src/membership.js`, run `impact --changed`. `source.paths` is `["src/membership.js"]` and `source.computedFrom` is `"scan-cache"`.

### User Story 4 - Fast sync after a small edit (Priority: P1)

After a full sync, a sync with up to 50 changed files finishes in under 5 seconds and parses only the changed files.

**Independent Test**: Count parser calls. After a full sync of the fixture, change one file and sync again: exactly one parse call.

### User Story 5 - Scan bigger repositories (Priority: P2)

A team with 8,000 source files sees all of them scanned. A team over the cap sees a warning naming the cap.

**Independent Test**: With `settings.scan.maxFiles: 3` and 5 source files, sync reports `scan.truncated: true` and a diagnostic.

## Requirements

- **FR-001**: `impact(input)` MUST take exactly one of `{ id }`, `{ paths }` or `{ changed: true }`. Zero or several forms give `VALIDATION_FAILED`. An unknown `id` gives `NOT_FOUND`. A path outside the root gives `PATH_OUTSIDE_ROOT`.
- **FR-002**: Impact MUST traverse items with status `approved` or `proposed` and links with status `approved` or `proposed`, direction both, `maxDepth` 4, using `buildSpecGraph` (spec 014) and `traverseKnowledgeGraph`. Amended 2026-12-18 by [spec 023](../023-impact-fan-out/spec.md) (D-39): a workflow, actor or entity other than the start item, a code file reached by a parser edge rather than a stored link, and the far end of a `calls` or `imports` edge are reported but not expanded.
- **FR-003**: The report MUST follow [data-model.md](data-model.md) section "Impact report". Every affected entry MUST carry its link path and whether each link on it is approved or proposed.
- **FR-004**: For `{ paths }` and `{ changed }`, start nodes MUST be the `code:` nodes for each changed file and each symbol in it. For a removed file, start from link endpoints that name it. Amended 2026-12-18 by [spec 023](../023-impact-fan-out/spec.md) (D-39): an `imports` edge that touches a start node is walked, so the files that import a changed file are reached one level out and expanded.
- **FR-005**: `{ changed: true }` MUST compare the current tree with `.spec/.cache/scan.json` using `detectDrift` from `src/platform-services.js`. With no cache, it MUST fail with `VALIDATION_FAILED` and `details.reason: "no-scan-cache"`.
- **FR-006**: `impact` MUST be read-only. It writes nothing, not even the cache.
- **FR-007**: `sync({ paths, full })` MUST reuse cached parse results for files whose hash did not change. `full: true` ignores the cache. `paths` limits the rescan to those paths, and other files keep their cached entries.
- **FR-008**: `scanRepository(root, options)` MUST accept `{ maxFiles, maxFileBytes, paths }` with defaults 10000 and 512000, and MUST return `truncated: true` when it stops at `maxFiles`. The service reads the values from `project.json` `settings.scan`.
- **FR-009**: `buildCodeGraph` MUST keep its signature. Cached parse results reach it through a caching parser registry.
- **FR-010**: `trace(id, { depth = 3 })` MUST return the traversal from `id` with paths, for `spec-trace`. `depth` from 1 to 8, or `VALIDATION_FAILED`.
- **FR-011**: CLI `speccraft impact <ID> | --paths a,b | --changed [--json]`, CLI `speccraft trace <ID> [--depth n] [--json]` (spec 010 cli-commands.md) and MCP tools `spec-impact` and `spec-trace` MUST call these methods. MCP `spec-impact` takes `id` or `paths` only (spec 011 mcp-tools.md §4.7, the impact tool); `changed` is CLI and service only.
- **FR-012**: A changed `settings.scan` value or parser version MUST invalidate the whole cache.

## Edge Cases

- The scan cache is corrupt or has another `schemaVersion`: sync does a full scan and replaces it; `impact --changed` fails with `no-scan-cache`.
- A file is renamed: it shows as one removed and one added path. Links to the old path start from the removed path.
- A changed path has no symbols and no links: it appears in `changedCode` with `symbols: []` and adds nothing else.
- A file's time changed but its content did not: it is read and hashed, not parsed.
- A file grows over `maxFileBytes`: it is dropped from the scan and listed as removed.
- More than 5000 nodes reached: retry with lower depth, set `truncatedDepth`.
- Impact on a deprecated or rejected item: allowed; the report notes the status and traversal still starts there.

## Success Criteria

- **SC-001**: User stories 1 to 3 give the listed results on the fixture.
- **SC-002**: Incremental sync of ≤ 50 changed files takes < 5 s on the 10k-file bench fixture (product scope §8, quality targets; measured by spec 019).
- **SC-003**: After an unchanged-tree sync, the parser is called zero times.
- **SC-004**: On `benchmarks/labelled/change-impact.json`, recall of affected items ≥ 0.80 and precision ≥ 0.70. These are the product scope §8 targets (the quality targets table; decision D-26).
- **SC-005**: A 10,000-file repository is fully scanned with default settings.

## Assumptions

- Spec 014 provides `buildSpecGraph` and the `sync` method this spec extends.
- Spec 009 provides changeset items with a `targets` list of item IDs.
- File modification times can be wrong after a checkout, so a changed size or time leads to a hash check, never straight to a parse.
