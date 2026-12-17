# Feature Specification: Store read snapshots for long-running servers

**Feature Branch**: `020-store-read-snapshots`
**Created**: 2026-12-17
**Status**: Implemented 2026-12-17; see [tasks.md](tasks.md)
**Scope**: spec 019 performance gate `mcpP95Ms` (under 500 ms at 10k files); store contract in [spec 008](../008-spec-store/spec.md)

## Why

The 10k benchmark (spec 019 T014) failed `mcpP95Ms` with 1,768.6 ms on 2026-12-17. A sync of 10,000 source files leaves about 30,000 finding files in `.spec/items/finding/`. Before this spec, every read checked the size and timestamps of every store file, so that a file changed on disk is never served from the in-process record cache. On Windows that check alone costs about 300 ms per full read (about 10 µs per `stat`), and `spec-search` reads every item. After two fixes that did not change behaviour (snippets built only for the returned page, shared frozen records), MCP p95 was 457–502 ms: on the limit, with no margin.

`speccraft mcp` and `speccraft serve` run for a long time and serve many reads of a store that rarely changes between them. They can learn about changes from the operating system instead of checking every file on every read.

## User Scenarios & Testing

### User Story 1 - Fast repeated reads from an agent (Priority: P1)

An agent connected to `speccraft mcp` on a 10,000-file repository calls `spec-search` and `spec-requirement-get` in a loop. Each call returns in well under 500 ms, because unchanged store folders are not checked file by file.

**Independent Test**: `npm run bench -- --scale 10000` reports `mcpP95Ms` below 500.

### User Story 2 - Changes are still seen (Priority: P1)

A person approves an item with the CLI, runs `git checkout`, or edits an item file in an editor while `speccraft serve` is running. The next read through the server returns the new content.

**Acceptance Scenarios**:

1. **Given** a server with snapshots on, **When** another SpecCraft process writes an item, **Then** the next read returns it. SpecCraft writes replace files by rename, which changes the folder's modification time, and append to `.spec/audit.jsonl`; both are checked on every read.
2. **Given** a server with snapshots on, **When** a file is edited in place, **Then** a read returns the new content once the operating system has reported the change (normally milliseconds), and in any case once the snapshot is older than `maxAgeMs` (5 s).
3. **Given** the watcher for a folder reports an error, **When** the folder is read, **Then** every file is checked as before.
4. **Given** `SPECCRAFT_STORE_WATCH=0`, **When** the server starts, **Then** no watcher is created and every read checks every file.

## Requirements

- **FR-001**: `watchStore(root, options)` in `src/spec-store.js` watches each existing store folder (`items/<type>/`, `links/`, `changesets/`) with a non-recursive `fs.watch`, and folders created later on first read. It returns `{ close() }`.
- **FR-002**: Only shared reads (`list*({}, { shared: true })`, used by read-only service methods) use a folder snapshot. Mutation paths and every read in a process without `watchStore` keep the per-file check.
- **FR-003**: A folder snapshot is reused only while: the folder's watcher is healthy; no watcher event arrived since the snapshot's read started; the folder's own `mtimeMs` and the `audit.jsonl` size and `mtimeMs` are unchanged; and the snapshot is younger than `maxAgeMs` (default 5,000 ms).
- **FR-004**: A write through any store in the process drops the snapshot of the folder it wrote to.
- **FR-005**: A snapshot also returns the stats it was built from, so `revision({ stats })` stays consistent with the records returned.
- **FR-006**: `speccraft mcp` and `speccraft serve` call `watchStore` unless `SPECCRAFT_STORE_WATCH=0`, and close it on exit.

## Success Criteria

- **SC-001**: `npm run bench -- --scale 10000` reports `mcpP95Ms` below 500 on the reference laptop.
- **SC-002**: `npm test` passes, including tests for each acceptance scenario above.

## Out of scope

- Watching source code for impact and context (they still walk the repository on every call; `contextMs` passes at 10k).
- Recursive watchers: on Linux, Node implements them by watching every subdirectory, which is costly in large repositories.
