# Feature Specification: `.spec/` store

**Feature Branch**: `008-spec-store`
**Created**: 2026-11-27
**Status**: Implemented, 2026-12-16
**Scope**: [product scope](../../docs/product-scope.md) §6.1 (store layout), §6.2 (item types and IDs), §6.3 (item envelope), §6.8 (error codes), §6.10 (evidence)
**Covers**: FR-001, FR-004, FR-009, FR-021, FR-023; acceptance criteria AC-01, AC-02, AC-10, AC-14

## Summary

Store project knowledge in the repository under `.spec/`, one JSON file per item, link and change set, with a hash-chained audit log. Output is byte-stable so Git diffs show only real changes. This spec covers the store and schema only. Lifecycle rules, actors and the service layer are in [spec 009](../009-item-lifecycle/spec.md).

## User Scenarios & Testing

### User Story 1 - Keep the spec in Git (Priority: P1)

A developer initializes a store in a repository, adds items, and commits `.spec/`. A teammate pulls and reads the same items.

**Independent Test**: Call `store.init()` in a temp directory, write two items, read them back from a new store instance, and check the folder layout and `.gitignore` entry.

### User Story 2 - Reviewable diffs (Priority: P1)

A reviewer looks at a pull request that changed one requirement. The diff shows only the changed fields of that one file.

**Independent Test**: Write the same item twice with keys in different insertion order; the bytes on disk are identical. Change one field; only that line and `version`/`updatedAt` lines change.

### User Story 3 - No lost updates (Priority: P1)

Two writers change the same item at the same time. One wins; the other gets `VERSION_CONFLICT` and can retry.

**Independent Test**: Two `writeItem` calls with the same `expectedVersion` run in parallel under the store lock. Exactly one resolves; the other rejects with code `VERSION_CONFLICT`.

### User Story 4 - Tamper-evident history (Priority: P2)

A lead checks that nobody edited the audit log by hand.

**Independent Test**: Append three audit records, edit the second line on disk, and call `verifyAudit()`. It returns `{ ok: false, brokenAt: 2 }`.

## Requirements

- **FR-001**: `init({ name })` MUST create `.spec/project.json`, `.spec/items/`, `.spec/links/`, `.spec/changesets/`, an empty `.spec/audit.jsonl` and `.spec/.cache/`. It MUST add `.spec/.cache/`, `.spec/.lock` and `.spec/audit.jsonl.lock` to the repository `.gitignore`, creating the file if needed. A second call MUST change no file and return `{ created: false }`.
- **FR-002**: Each item MUST be stored at `.spec/items/<type>/<ID>.json`, each link at `.spec/links/<LINK-ID>.json`, each change set at `.spec/changesets/<CS-ID>.json`.
- **FR-003**: Every file the store writes MUST be produced by `stableStringify`: keys sorted recursively by code point, 2-space indent, `\n` line endings, one trailing newline, UTF-8 without BOM.
- **FR-004**: IDs MUST be `<PREFIX>-<n>` with `n` zero-padded to 4 digits and allowed to grow past 4 digits. The next `n` MUST come from `project.json` `counters` under the store lock. An ID MUST never be reused.
- **FR-005**: `writeItem({ item, expectedVersion })` MUST validate the item with `validateItem` and fail with `VALIDATION_FAILED` listing every bad field. `expectedVersion: 0` MUST mean "create"; it fails with `VERSION_CONFLICT` if the file exists. Any other value MUST equal the stored `version`, or the write fails with `VERSION_CONFLICT`. The store sets `version = expectedVersion + 1`.
- **FR-006**: Writes MUST be atomic (temp file then rename) using `persistAtomically` from `src/file-job-queue.js`.
- **FR-007**: All write sequences MUST run inside `store.withLock(fn)`, which uses `FileJobQueue.withLock` with the explicit lock path `.spec/.lock` (product scope §6.1, store layout).
- **FR-008**: `appendAudit(entry)` MUST append one record to `.spec/audit.jsonl` with `sequence`, `previousHash`, `hash` and `createdAt` set by the log, using `DurableAuditLog` from `src/file-stores.js`. Caller-supplied values for those four fields MUST be ignored.
- **FR-009**: `verifyAudit()` MUST return `{ ok: true, records: n }` or `{ ok: false, brokenAt: <sequence>, reason }` naming the first bad record.
- **FR-010**: Reading a file that is not valid JSON or fails schema MUST throw `STORE_CORRUPT` with `details.path` (repository-relative) and `details.reason`. Reading anything before `init` MUST throw `STORE_NOT_INITIALIZED`.
- **FR-011**: `listItems` MUST return items sorted by type folder name, then by numeric ID. Missing type folders count as empty.
- **FR-012**: The schema module MUST export the enums and validators named in [data-model.md](data-model.md) and reject unknown top-level fields with rule `unknown`.
- **FR-013**: The store MUST NOT add any npm dependency and MUST NOT read or write outside `<root>/.spec/` and `<root>/.gitignore`.
- **FR-014**: Existing exports of `src/spec-model.js`, `src/knowledge-graph.js` and `src/file-stores.js` MUST keep their current behavior. The store is new code beside them.
- **FR-015** (added 2026-12-17, spec 019 benchmark): Reads MAY serve a record from a process-wide cache only while the file's size, mtime, ctime and inode are unchanged. Read-only callers may pass `{ shared: true }` to `listItems`, `listLinks` and `listChangesets` and get deep-frozen records shared between callers. In processes that call `watchStore` (`speccraft mcp`, `speccraft serve`), shared reads may reuse a whole folder without checking each file, under the rules in [spec 020](../020-store-read-snapshots/spec.md): an in-place edit is then seen once the operating system reports it, or after 5 s at most.

## Edge Cases

- `.spec/` exists but `project.json` is missing: reads throw `STORE_NOT_INITIALIZED`; `init` creates the missing parts and keeps existing item files.
- `project.json` has `schemaVersion` greater than 1: throw `STORE_CORRUPT` with reason `unsupported schemaVersion 2`.
- An item file name and its `id` field differ: `STORE_CORRUPT`, reason `id mismatch`.
- An item file sits in the wrong type folder: `STORE_CORRUPT`, reason `type folder mismatch`.
- A stale `.spec/.lock` from a crashed process: `FileJobQueue` reaps it after `lockStaleMs` (30 s).
- A file with CRLF line endings after a Windows checkout: reads accept it; the next write rewrites it with LF.
- Counter past 9999: `REQ-10000`. Sorting is numeric, so `REQ-10000` follows `REQ-9999`.
- `.gitignore` already contains `.spec/.cache/` (with or without trailing slash): no duplicate line.
- `.spec/items/` already holds item files but `project.json` is missing: `init` sets each counter to the highest existing ID number for that prefix, so `nextId` never reuses an ID (FR-004). Added during implementation on 2026-12-16.
- Empty `audit.jsonl`: `verifyAudit()` returns `{ ok: true, records: 0 }`.

## Success Criteria

- **SC-001**: AC-01, AC-02, AC-10 (store part) and AC-14 in the product scope pass in `test/spec-store.test.js`.
- **SC-002**: Writing 1,000 items and listing them takes under 2 s on the reference laptop. Measured by `npm run bench` as metric `storeWriteListMs` (spec 019 data model) since 2026-12-17; `test/spec-store.test.js` "list 1000 items" keeps only the correctness check, because a wall-clock limit failed at random while test files ran in parallel.
- **SC-003**: `npm test` passes with the existing tests unchanged (51 when this spec was implemented on 2026-12-16; the draft counted 44 before later specs added tests).
