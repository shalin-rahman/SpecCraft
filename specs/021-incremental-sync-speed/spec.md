# Feature Specification: Faster incremental sync on large stores

**Feature Branch**: `021-incremental-sync-speed`
**Created**: 2026-12-17
**Status**: Implemented 2026-12-17. `incrementalSyncMs` passes; the full 10k benchmark still fails on `contextMs` (see [tasks.md](tasks.md) T005)
**Scope**: spec 019 performance gate `incrementalSyncMs` (under 5,000 ms at 10k files); sync behaviour in [spec 014](../014-spec-vs-code/spec.md) and [spec 016](../016-impact-incremental-sync/spec.md)

## Why

The 10k benchmark (spec 019 T014) failed `incrementalSyncMs` with 11,760 ms on 2026-12-17 (Windows, clean run). The benchmark runs a full sync of 10,000 code files, which leaves about 30,300 finding files in `.spec/items/finding/`, edits 50 files and times one incremental sync.

A warm incremental sync on that fixture, profiled phase by phase with `node:inspector` (2026-12-17), spends most of its time reading the store, not the 50 changed files. The edits change no findings, so nothing is written apart from the cache files and one audit record.

| Phase | ms |
|---|---|
| scan and parse (`codeFacts`) | 1,471 |
| compare: list every item | 882 |
| compare: list every link | 22 |
| compare: `revision()` (one `stat` per store file) | 592 |
| `compareSpecToCode` | 1,923 |
| sync: list every item and link again, for drafts | 1,158 |
| findings writer: list every finding again, load the index | 1,110 |
| cache writes (`verification.json`, `findings-index.json`, `scan.json`) | 596 |
| total | 7,857 (profiler on) |

None of the three listings opens a file, because the records are already cached in memory. Each one still checks every file with `stat` and parses a fresh copy of every record.

## User Scenarios & Testing

### User Story 1 - Incremental sync after a small edit (Priority: P1)

A developer on a 10,000-file repository changes a few files and runs `speccraft sync`. It finishes in under 5 seconds.

**Independent Test**: `npm run bench -- --scale 10000` reports `incrementalSyncMs` below 5,000 and every other gate still passes.

### User Story 2 - Same results (Priority: P1)

The same sync, before and after this change, returns the same report, writes the same findings with the same IDs, versions and history, the same cache files and the same audit summary.

**Acceptance Scenarios**:

1. **Given** the 10k fixture after a full sync and 50 edits, **When** the incremental sync runs with the old code and with the new code on identical copies, **Then** the sync results are equal apart from `generatedAt` and `storeRevision`, and the `.spec` folders are equal apart from timestamps and source-file modification times. (Each run generates its own fixture, so finding timestamps differ, and with them the store revision.)
2. **Given** a store with findings, **When** sync runs, **Then** each store record is read once.

## Requirements

- **FR-001**: Sync lists items and links once per run, inside its store lock, and uses that one listing for the comparison, the finding drafts and the findings writer.
- **FR-002**: The store revision that sync records is computed from the same file states as that listing (`revision({ stats })`, as impact and context already do), so the report's `storeRevision` describes the records it compared.
- **FR-003**: `recordFindings` accepts the stored findings from its caller (`stored`). Without it, it lists them as before, so review (spec 012) is unchanged.
- **FR-004**: Sync keeps unshared reads with the per-file check (spec 020 FR-002): it never uses a folder snapshot.
- **FR-005**: Before comparing, sync and verify read the source files the comparison may need several at a time, into the same text map `readText` serves from (plan step 5).
- **FR-006**: `createKnowledgeGraph` takes `copyInputs` (default `true`). `buildSpecGraph` passes `false`, because it builds every node and edge for that call alone (plan step 6). The graph is the same either way.

## Success Criteria

- **SC-001**: `npm run bench -- --scale 10000` reports `incrementalSyncMs` below 5,000 on the reference laptop, and all other gates pass.
- **SC-002**: `npm test` passes, with focused tests for FR-001, FR-003 and FR-006. FR-005 is covered by the existing sync tests whose H2 contradictions and stale evidence read source lines through `readText`.

## Out of scope

- Fewer finding files (one per undocumented symbol): a product decision, not a performance fix.
- Skipping the comparison for unchanged files: the report covers the whole store and every requirement.
