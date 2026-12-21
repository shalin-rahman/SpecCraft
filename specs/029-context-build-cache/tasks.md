# Tasks: Context builds without a full rescan

**Input**: [spec.md](spec.md), [plan.md](plan.md), decision D-59
**Status**: In progress, 2026-12-21

## Progress (2026-12-22, handoff)

- **Code, uncommitted, written but untested beyond existing tests:**
  - `incrementalScan({ only })` and the `usedCache` result field in `src/scan-cache.js`.
  - `loadScanCache` keeps the parsed cache in memory (deep-frozen) while the file's size, mtime and ctime are unchanged.
  - `repositoryRootOf` in `src/repository-platform.js`.
  - `codeFacts({ recheck })` with facts reuse (`CACHED_FACTS`), plus the two-pass `buildContext` that records the paths it used, in `src/spec-service.js`.
- **Tests:** the 187 existing tests in `context-compiler`, `scan-cache`, `spec-service` and `impact` pass, so nothing writes to the frozen scan cache. The new tests listed under T001–T003 are not written yet, and the full `npm test` has not been run.
- **Timing, not trustworthy:** on the 10k fixture (`%TEMP%\speccraft-bench\10000`), 12 builds took 2.6–8 s each (first 90 s), down from 10–17 s (first 86 s).
  - The machine was overloaded during these runs: total CPU 100%, on battery on the Balanced plan, a C++ compile (`cl`) and VS Code processes busy, and TortoiseGit's status cache active.
  - A warm unfiltered `listItems` of 31,282 records took 7–11 s on both C: and D: copies, against about 350 ms on 2026-12-17. Re-measure on mains power with the machine idle before drawing conclusions.
- **Profile of a warm build** (overloaded machine): stat calls and I/O waits about 2.5 s, mostly from the store, because context lists every item (31,282 files, about 30,000 of them findings) and each read stats every file without watchers. Then `readRecord` copies, and per-call whole-cache work in `incrementalScan`: `isCacheShape` over 10,000 entries, the `compareWalkOrder` sort of every file in scoped mode, `{ ...old }` copies, and `toCache`.
- **Next steps if the idle re-measure still fails:**
  1. Memoize the `isCacheShape` and `usableCache` checks per frozen cache object (WeakSet).
  2. Skip the sort, the entry copies and `toCache` in `only` mode when no path changed.
  3. Avoid listing every finding in `buildContext`, if the compiler only needs findings that target reached nodes. Check `compileContextPackage` first, because the package must not change (FR-001).

## Phase 1: Scan layer

- [ ] T001 `incrementalScan(root, { only: true, paths })` in `src/scan-cache.js` (plan 1). Tests in `test/scan-cache.test.js`:
  - `only with no paths reads no file and keeps the cache`
  - `only rechecks a changed file and reports drift`
  - `only without a usable cache walks everything`
- [ ] T002 In-memory reuse in `loadScanCache` (plan 2). Test: `loadScanCache returns the kept cache until the file changes`.

## Phase 2: Context

- [ ] T003 `codeFacts(project, { recheck })` and the two-pass `buildContext` (plan 3, 4). Tests in `test/context-compiler.test.js`:
  - `context from the scan cache equals a full-scan package`
  - `a changed linked file is rechecked and its excerpt is current`
  - `an unrelated changed file is not read` (D-59)
  - `no scan cache: one full scan as before`

## Phase 3: Converge

- [ ] T004 `npm test`; `npm run bench:quality` context relevance unchanged (SC-002); 10k bench `contextMs` under 2,000 (SC-001). Record the numbers here and in spec 019 T014. Update spec status and spec 015's note on code freshness.

## Analysis (before implementing, 2026-12-21)

- A1. The draft FR-001 says "byte-identical for a given store and file contents". Under D-59, that holds when no file the package does not use changed since the last scan; FR-001 is narrowed to that.
- A2. `buildContext` uses `facts.symbols` (whole-repo exported symbols, for title-matched suggestions), `facts.codeGraph` (line ranges through `codeInfo`), the scanned file set and `facts.scan.revision`. All four come from the cache in pass 1; rechecked files update them in pass 2.
- A3. Recording paths through `codeInfo` and `readGuarded` covers every file that affects the package: line ranges come only from `codeInfo`, and excerpts only from `readGuarded`.
- A4. `scan.truncated` is not used by context; taking it from the cache keeps other readers right.
