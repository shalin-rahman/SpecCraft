# Implementation Plan: Store read snapshots

**Spec**: [spec.md](spec.md) · **Created**: 2026-12-17

## Current behaviour (measured 2026-12-17, 10k fixture, Windows)

- `spec-search` through MCP: about 360 ms warm, of which about 300 ms is one `stat` per store file (32,292 files). MCP p95 over the benchmark's 200 calls: 457 ms and 502 ms in two runs.
- `src/spec-store.js` already keeps a process-wide record cache (entry reused while size, mtime, ctime and inode match) and hands read-only callers shared frozen records (`{ shared: true }`).

## Design

1. **Registry** (module level in `src/spec-store.js`, beside the record cache): `WATCHED` maps a `.spec` directory to `{ maxAgeMs, watchImpl, folders: Map<dir, { watcher, generation, healthy }> }`. A watcher's `change`/`rename` event increments `generation`; `error` sets `healthy = false` and closes it.
2. **Snapshots**: `FOLDER_SNAPSHOTS` maps a folder path to `{ kind, records, stats, generation, takenAt, folderMtimeMs, auditSize, auditMtimeMs }`. `readFolder(..., shared, stats)` checks the snapshot first (FR-003). On a miss it notes `generation` before reading, reads every file as today, and stores a snapshot only when the folder is watched and healthy. Snapshot `records` are the shared frozen objects, so a hit returns a new array of the same objects (callers sort and filter the array).
3. **Invalidation on write**: `writeRecord` and `removeLink` delete the folder's snapshot (FR-004).
4. **Entry point**: `watchStore(root, { maxAgeMs = 5000, watchImpl = watch } = {})` registers the root and starts watchers for the folders that exist. `readFolder` starts a watcher for a folder of a watched root that has none yet. `close()` closes the watchers and drops the root's snapshots.
5. **CLI**: the `mcp` and `serve` commands in `src/cli.js` call `watchStore(root)` unless `SPECCRAFT_STORE_WATCH=0`, and close it when the command ends.
6. **Test hook**: `recordCacheStats()` gains `snapshotHits`.

## Risks

- **Missed events**, such as a watcher buffer overflow or a network drive: covered by `maxAgeMs` (5 s) and by the folder mtime and audit checks for SpecCraft's own writes.
- **Windows handles**: an open watcher can stop a folder being removed. Only long-running commands open watchers, and they close them on exit; tests close every watcher they open.
- **Benchmark**: `readP95Ms` measures an in-process service without watchers, so it is unchanged. `mcpP95Ms` runs `bin mcp`, which watches.
