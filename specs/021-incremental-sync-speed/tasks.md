# Tasks: Faster incremental sync

**Input**: [spec.md](spec.md), [plan.md](plan.md)
**Status**: T001–T004 and T006 done 2026-12-17. T005 is open: `incrementalSyncMs` passes, but the 10k benchmark still fails on `contextMs` (spec 022 T004).

## Phase 1: One store read per sync

- [x] T001 `recordFindings` takes an optional `stored` list (plan 3), in `src/findings.js`. Test in `test/findings.test.js`: `recordFindings uses the stored findings it is given`. Spec 012 data-model §4.3 notes the new option.
- [x] T002 `compareNow` lists the store once, with stats, and passes those stats to `revision({ stats })`. `sync` reuses the same lists for its drafts and for the findings writer (plan 1–2), in `src/spec-service.js`. Test in `test/spec-vs-code.service.test.js`: `sync reads each store record once`.

## Phase 2: Check

- [x] T003 Compare old and new sync results on the 10k fixture (spec US2 scenario 1).
  - Done 2026-12-17. The HEAD code (b0ad4d7) and the new code each generated the fixture, ran a full sync, edited the same 50 files and ran one incremental sync.
  - The sync results matched apart from `generatedAt` and `storeRevision`. Both `.spec` folders held 32,297 files, and they matched apart from timestamps; `scan.json` differed only in source-file modification times. Audit operations, summaries and details matched.
  - `storeRevision` differs because each run's findings carry their own creation time. Recomputing the revision from disk for the new store gave the value the sync reported.
- [x] T004 Profile again and apply plan step 4 if needed.
  - It was needed: after T001–T002 a benchmark-style run still took 5,760 ms. Added plan step 5 (read linked source files ahead, in parallel; FR-005) and step 6 (`copyInputs: false` in `buildSpecGraph`; FR-006).
  - Test in `test/knowledge-graph.test.js`: `copyInputs false gives the same graph without copying`.

## Phase 3: Converge

- [ ] T005 `npm test` passes and `npm run bench -- --scale 10000` passes every gate. Record the numbers in spec 019 tasks.md T014.
  - `npm test`: 825/825 after this spec, 830/830 after spec 022.
  - The script used for T003 runs the benchmark's sync steps on their own. Incremental sync time, fixture in a temp folder on C:: 6,128 ms with the HEAD code, 5,760 ms after T001–T002, 3,674 ms after T004.
  - The first full benchmark run after T004 still failed: `incrementalSyncMs` 6,638. At that point the benchmark built its fixture in `benchmarks/.generated/10000/`, inside the project. While it ran, TortoiseGit's status cache used 150 s of CPU, Explorer 110 s and VS Code 73 s, all reacting to the ~30,000 files the full sync writes, even though `.gitignore` excludes that folder. Run again in the same folder once things had calmed down, the incremental sync took 3,440 ms. T006 moves the fixture out of the project.
  - After T006 and spec 022, two full runs gave `incrementalSyncMs` 3,901 and 3,653 ms. Both runs failed `contextMs` (3,240 and 2,353 against 2,000), which neither spec changes; see spec 022 T004.
- [x] T006 Build the benchmark fixture in `<os temp>/speccraft-bench/<scale>/` instead of `benchmarks/.generated/<scale>/` (decision D-35 in `docs/product-scope.md`).
  - Changed in `benchmarks/run.js`. `runBenchmark({ out })` and `generateFixture`'s own default are unchanged. Spec 019 spec.md and data-model.md, and `docs/workspace-setup.md`, describe the new location.
  - The first two runs after the move: (1) `incrementalSyncMs` 5,033, `readP95Ms` 743.4 and `contextMs` 2,389 all failed. A check straight afterwards found the machine idle, so the cause of that slow run is unknown. (2) `incrementalSyncMs` 3,708 passed, but `readP95Ms` failed at 539.4.
  - `readP95Ms` turned out to depend on the drive. The same read loop, run on an idle machine and alternating between copies, gave a p95 of 496–504 ms on the C: temp copy and 407–451 ms on the D: copy. Earlier D: runs passed at 471.9 and 469.8, so this metric was already close to its limit. A larger libuv thread pool (`UV_THREADPOOL_SIZE=16`) made it slower (800–860 ms). Spec 022 fixes it: 181.1 and 150.4 ms in the next two runs.

## Analysis (before implementing, 2026-12-17)

- A1. `recordFindings` is called by `sync` (through `findingsWriter`) and `review` in `src/spec-service.js`, and by `test/findings.test.js`. Only `sync` passes `stored`.
- A2. `compareNow` is called by `sync` and `verify`. `verify` uses only `report`.
- A3. The findings writer only writes findings that changed, so the benchmark's incremental sync writes none. Rewriting unchanged findings is not a cost.
- A4. Sync changes the store, so it keeps the per-file check and never uses a folder snapshot (spec 020 FR-002).
- A5 (added with T004). `createKnowledgeGraph` is called by `buildSpecGraph` (`src/spec-graph.js`) and `src/spec-model.js`. Only `buildSpecGraph` passes `copyInputs: false`. `spec-model.js` passes project records it does not own, so it keeps the copy.
