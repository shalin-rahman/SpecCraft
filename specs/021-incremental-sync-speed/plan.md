# Implementation Plan: Faster incremental sync

**Spec**: [spec.md](spec.md) · **Created**: 2026-12-17

## Current behaviour (measured 2026-12-17, 10k fixture, Windows)

See the phase table in [spec.md](spec.md). In `src/spec-service.js`, `compareNow` calls `store.listItems()`, `store.listLinks()` and `store.revision()`. `sync` then calls `listItems()` and `listLinks()` again to build drafts. `recordFindings` in `src/findings.js` calls `listItems({ type: "finding" })` a third time. `revision()` runs a fresh `stat` on every store file.

## Design

1. `compareNow(generatedAt, project, scope)` lists with `store.listItems({}, { stats })` and `store.listLinks({}, { stats })`, unshared, then calls `store.revision({ stats })`. It returns `items` and `links` next to `report`, and `verify` ignores them.
2. `sync` builds drafts from the returned `items` and `links`, and passes `stored: items.filter((item) => item.type === "finding")` to the findings writer. A full `listItems()` returns folders in sorted order and each folder sorted by `compareIds`, so the filtered list is in the same order as `listItems({ type: "finding" })`.
3. `recordFindings(ctx, drafts, { scope, run, stored })`: when `stored` is an array, it is used instead of listing. `loadFindingsIndex` already takes the listed findings.
4. Re-profile. If a warm incremental sync is still above about 3,500 ms (leaving margin for the benchmark process, which has run a full sync first), look next at `compareSpecToCode` (graph build, re-reading source lines) and the cache writes. Record any extra step here before implementing it.

### Added after re-profiling (step 4, 2026-12-17)

After steps 1–3, a benchmark-style run (generate, full sync, 50 edits, incremental sync in one process) took 5,760 ms. `compareSpecToCode` was the largest phase at 2,117 ms. Two costs in it:

5. **Source reads one at a time.** The comparison reads each linked file through `readText`, which uses `readFileSync` for files the scan cache reused (930 files at 10k, about 600 ms). `codeFacts` now also returns `preload(paths)`, which reads those files 32 at a time into the same map `readText` serves from. `compareNow` preloads the files named by the code ends of live links and by the locators of evidence those links cite. That can include a few files the comparison never asks for, which only costs time; `readText` returns the same text whether a file was read ahead or not.
6. **Deep copy of every graph node and edge.** `createKnowledgeGraph` in `src/knowledge-graph.js` runs `structuredClone` on each input node and edge (about 390 ms for the 10k code graph). `buildSpecGraph` builds those objects for that one call and never touches them again. `createKnowledgeGraph` takes `copyInputs` (default `true`, so other callers keep the copy); `buildSpecGraph` passes `false`. `createKnowledgeNode` and `createKnowledgeEdge` keep their signatures.

Considered and not done: frozen shared records for sync's listing (saves about 300 ms of `JSON.parse`, but sync is a mutation and must not use folder snapshots, which would need a new store option), and building `stableStringify` paths only on error (about 70 ms on `scan.json`).

## Risks

- **Records shared between phases**: the comparison, the drafts and the writer now get the same objects. Each listing returns unshared copies, so the store cache is unaffected. `recordFindings` builds new objects for every change (`nextVersion`, `createFinding`), and `syncDrafts` copies evidence. Checked by comparing old and new results on the 10k fixture.
- **Revision from earlier stats**: a file changed after the listing and before `revision()` now counts with the state that was compared. Writes go through the store lock that sync holds.
- **Preload reads a file the comparison would not**: only costs time. A file that cannot be read is stored as missing, as `readText` already does.
