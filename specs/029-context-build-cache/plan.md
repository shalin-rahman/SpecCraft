# Implementation Plan: Context builds without a full rescan

**Spec**: [spec.md](spec.md) · **Created**: 2026-12-21 · **Decision**: D-59

## Current behaviour (measured 2026-12-21, 10k fixture in the OS temp folder, Windows)

- `buildContext` takes 10–17 s per call (86 s for the first). The scan cache is valid: `incrementalScan` reparses nothing and finds no drift, but it still takes 3.4–4.5 s, because walking 12,000 files and stat'ing each takes 4–6 s in `%TEMP%` (about 450 ms for the same tree on D:).
- `codeFacts` also parses `.spec/.cache/scan.json` (26 MB) and builds the whole code graph on every call.

## Design

1. **Recheck-only scan** (`src/scan-cache.js`). `incrementalScan` gets `only: true`: with a usable cache, it walks only `paths` (none when `paths` is empty), keeps every other cached file unread, and takes `truncated` from the cache. Without a usable cache, `only` is ignored and the walk is full, as now (FR-003).
2. **Scan cache in memory** (FR-004). `loadScanCache` keeps the last parsed cache per file and reuses it while the file's size and mtime are unchanged. It hands out the same object, which callers already treat as read-only (`incrementalScan` copies entries with `{ ...old }`). Like the record cache, this applies in every process: it is keyed on the file's stat, not on watchers.
3. **Two-pass build** (`buildContext` in `src/spec-service.js`):
   1. Pass 1 builds code facts with `codeFacts(project, { recheck: [] })` and compiles the package, recording every path that `codeInfo` and `readGuarded` were asked about.
   2. If no path was recorded, or there was no usable cache, pass 1 is the result.
   3. Otherwise the recorded paths are rechecked with `codeFacts(project, { recheck: paths })`. If nothing changed (no reparse and no drift), pass 1 is the result.
   4. If something changed, the package is compiled again from the rechecked facts. A file reached only in that second compile is rechecked too, up to three rounds; after that, the last compile is returned.
4. **Facts in memory**. Building facts from cached parse results still builds the code graph for 10,000 files. `codeFacts` keeps the facts of the last cache-only build and reuses them while the cache object is the same and nothing was rechecked; a recheck that changes a file builds new facts.

## Byte-identity (FR-001)

When no file changed since the last scan, pass 1 sees the same files, parse results, order and revision as today's full walk. Checked by a test that compares today's package (full walk) with the new one on the membership fixture, and by the 10k bench comparing a package from each path.

## Risks

- A file that the package does not use and that changed since the last scan is not seen (accepted in D-59).
- A new source file is not seen until the next scan, even if a link names it: `scanned.has(path)` is false, so it gets no excerpt, as today for a file outside the scan.
