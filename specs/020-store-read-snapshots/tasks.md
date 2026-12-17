# Tasks: Store read snapshots

**Input**: [spec.md](spec.md), [plan.md](plan.md)
**Status**: Implemented 2026-12-17

## Phase 1: Store

- [x] T001 Add the watch registry, folder snapshots, `watchStore`, write invalidation and `snapshotHits` to `src/spec-store.js` (plan 1–4, 6).
- [x] T002 Tests in `test/spec-store.test.js`:
  - `snapshot: repeated shared reads skip per-file checks`
  - `snapshot: a write by another store is seen at once`
  - `snapshot: an in-place edit is seen after the watcher event`
  - `snapshot: a missed event is covered by maxAgeMs`
  - `snapshot: a watcher error falls back to per-file checks`
  - `snapshot: close stops snapshot use`
  - `snapshot: unshared reads never use a snapshot`

## Phase 2: Commands

- [x] T003 `mcp` and `serve` in `src/cli.js` call `watchStore` unless `SPECCRAFT_STORE_WATCH=0` and close it on exit (plan 5).
- [x] T004 Document `SPECCRAFT_STORE_WATCH` in `docs/workspace-setup.md` and the snapshot rule in `specs/008-spec-store/spec.md`.

## Phase 3: Converge

- [x] T005 `npm test` passes; `npm run bench -- --scale 10000` reports `mcpP95Ms` below 500. Record the numbers in spec 019 tasks.md T014.

## Analysis (before implementing, 2026-12-17)

- A1. The snapshot needs the shared records, not copies; a hit costs no `stat` per file, only two (folder and audit log). Checked: `readFolder` is the only path to a folder's records.
- A2. A watcher event can arrive while a full read is running. The generation is noted before the read, so such an event makes the stored snapshot stale at once.
- A3. `fs.watch` on a folder that does not exist yet throws; folders are watched once they exist, on the next read.
- A4. Impact and context also walk the source tree; that is out of scope here, because `contextMs` passes at 10k (1,783 ms of 2,000).
