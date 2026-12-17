# Tasks: Release packaging and quality gates

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md), [contracts/](contracts/)
**Format**: `[ID] [P?] [Story] Description`.

## Phase 1: Package (US1)

- [x] T001 [US1] Add `LICENSE` at the repository root and set `license` in `package.json` to match. Done by the main session, not by this feature's implementer.
- [x] T002 [US1] Remove `"private": true` from `package.json`. Done by the main session, not by this feature's implementer.
- [ ] T003 [US1] Update `package.json` per [contracts/package-json.md](contracts/package-json.md): `bin`, `exports`, `files`, `engines` `"node": ">=22"` (decision D-25, today `>=20`), scripts, `repository`. Also change "Node.js 20 or newer" in `README.md` to 22.
- [ ] T004 [US1] Create `src/index.js` exporting `createSpecService`, `SpecError`, `ERROR_CODES`, `version`.
- [ ] T005 [US1] Add the Node version check to `bin/speccraft.js`. Tests in `test/package.test.js`:
  - `package.json has bin exports files and no private flag`
  - `npm pack --dry-run lists bin src web/review styles.css LICENSE README.md CHANGELOG.md`
  - `npm pack --dry-run lists nothing from test specs docs benchmarks or .spec`
  - `src/index.js exports createSpecService SpecError and version`
  - `version equals package.json version`
  - `bin/speccraft.js --version prints the version and exits 0`
  - `package.json engines node is >=22`
  - `node version check rejects 21.9.0 and accepts 22.0.0` (export `checkNodeVersion(version)` from `bin/speccraft.js` or a helper)
- [x] T006 [US1] Create `scripts/run-tests.js` per the contract. Test `run-tests lists only test/*.test.js files` by exporting `listTestFiles(dir)` and calling it on a temp folder that contains `a.test.js`, `fixtures/b.js` and `helper.js`.
- [ ] T007 [P] [US1] Create `CHANGELOG.md` with an `Unreleased` section listing specs 008 to 019 by name. Under spec 016, note the changed default: a scan now reads up to 10,000 files (`settings.scan.maxFiles`), up from a fixed 2,000 (recorded as open in spec 016 task T014).

## Phase 2: CI (US2)

- [ ] T008 [US2] Create `test/support/block-network.js` and `test/block-network.test.js` per [contracts/ci-workflows.md](contracts/ci-workflows.md). Tests: `blocks fetch to example.com`, `blocks net.connect to 93.184.216.34`, `allows a server on 127.0.0.1`.
- [ ] T009 [US2] Create `.github/workflows/ci.yml` with jobs `test`, `coverage`, `offline`, `bench`, `quality`.
- [ ] T010 [US2] Run `npm run test:coverage` locally on Node 22.8+. If below 85%, add tests to the lowest-covered `src/` modules until it passes. List what was added in the PR.
- [ ] T011 [US4] Create `.github/workflows/release.yml` with the tag and version check.

## Phase 3: Performance benchmarks (US2)

- [x] T012 [US2] Create `benchmarks/generate-fixture.js` per [data-model.md](data-model.md). Tests in `test/benchmark-fixture.test.js` (use `files: 40`):
  - `same seed gives identical file contents`
  - `different seed gives different contents`
  - `file mix is 70 20 10 within one file`
  - `every 5th source file has a test file`
  - `generated store has files/20 approved requirements`
- [x] T013 [US2] Create `benchmarks/run.js` with `--scale` (default 1000) and the metrics and thresholds in data-model.md. Export `p95(samples)` and `judge(metrics, scale)`. Tests:
  - `p95 of 1..100 is 95`
  - `p95 of one sample is that sample`
  - `judge fails scanFullMs above the 1k gate`
  - `judge fails contextOverBudget above zero`
  - `judge uses 10k targets when scale is 10000`
  - Done 2026-12-17: `benchmarks/run.js`, `npm run bench`, tests in `test/benchmark-run.test.js` (the five above, plus `judge gates storeWriteListMs at 2000 on both scales and flags missing metrics` and `measureStoreWriteList writes and lists the items`). Added metric `storeWriteListMs` for spec 008 SC-002. A scale below 10,000 uses the 1k gate. The runner regenerates the fixture on each run.
  - The first 1k run on Windows (Node 26) failed four gates: `scanFullMs` 10748, `incrementalSyncMs` 3840, `readP95Ms` 573.5, `mcpP95Ms` 625.8. Cause: sync writes one finding file per undocumented symbol (3,031 at 1k files), and every unfiltered `listItems`, `search`, `trace` and `revision()` opened all of them. Fixes: a process-wide cache of parsed records and of file hashes in `src/spec-store.js`, reused only while a file's size, mtime, ctime and inode are unchanged and filled on write; parallel creates (16 at a time) before the in-order updates in `mutate` (`src/spec-service.js`); parsed-ID reuse in `compareIds` (`src/spec-schema.js`). After: `scanFullMs` 5133, `incrementalSyncMs` 1677, `readP95Ms` 126.8, `mcpP95Ms` 228.1, `contextMs` 437, `storeWriteListMs` 1003; all eight pass. Tests: three `record cache` tests in `test/spec-store.test.js`.
  - Watch at 10k: finding count grows with code size (about 30,000 files expected), and each unfiltered read still stats every file. Not run yet (T014).
- [ ] T014 [US2] Run `npm run bench -- --scale 1000` and `--scale 10000` locally. Commit the 10k result as `benchmarks/results/baseline-10000.json`.
  - 2026-12-17, 10k, Windows (i7-6820HQ, 8 threads, Node 26.15.0), after [spec 021](../021-incremental-sync-speed/spec.md): `scanFullMs` 40,740, `scanPeakRssMb` 402, `incrementalSyncMs` 6,638 (fail; 11,760 before spec 021), `readP95Ms` 471.9, `mcpP95Ms` 57.6, `contextMs` 1,706, `contextOverBudget` 0, `storeWriteListMs` 985. The other seven gates pass.
  - On a quiet machine the incremental sync took 3.4–3.7 s. In this run the fixture was still inside the project, and the ~30,000 files from the full sync kept TortoiseGit's status cache, Explorer and VS Code busy (about 2.2 cores) while the incremental sync was being timed. Details in spec 021 tasks.md T005. Not kept as the baseline.
  - 2026-12-17, same machine, fixture moved to the OS temp folder (spec 021 T006): `scanFullMs` 40,789, `scanPeakRssMb` 369, `incrementalSyncMs` 3,708, `readP95Ms` 539.4 (fail), `mcpP95Ms` 47.5, `contextMs` 1,989, `contextOverBudget` 0, `storeWriteListMs` 987. Reads were about 15–20% slower from the C: temp folder than from D: (see spec 021 T006). Not kept as the baseline.
  - 2026-12-17, after [spec 022](../022-paged-item-listing/spec.md), two runs: `scanFullMs` 40,798 / 41,099, `scanPeakRssMb` 398 / 390, `incrementalSyncMs` 3,901 / 3,653, `readP95Ms` 181.1 / 150.4, `mcpP95Ms` 51.7 / 42.2, `contextMs` 3,240 / 2,353 (fail), `contextOverBudget` 0 / 0, `storeWriteListMs` 1,139 / 1,041. `contextMs` is the slowest of 50 context builds. A typical build takes about 1.4 s, but single builds go past 2,000 ms with the older HEAD code as well; see spec 022 T004. Not kept as the baseline.

## Phase 4: Quality scoring (US3)

- [ ] T015 [US3] Create `benchmarks/adapters.js` with one adapter per set.
- [ ] T016 [US3] Create `benchmarks/score.js`. Tests in `test/benchmark-score.test.js` with tiny in-test sets:
  - `finding precision sums over the three finding sets`
  - `impact recall and precision sum over cases and gate at 0.80 and 0.70`
  - `a case fixture overrides the set fixture`
  - `context relevance is recall of mustInclude`
  - `false inclusion counts irrelevant over included`
  - `neutral items count only in the false inclusion denominator`
  - `release mode fails on a draft set`
  - `score exits 1 when a gated target is missed`
- [ ] T017 [P] [US3] Draft the labelled sets in data-model.md that no other spec drafts, with at least the minimum cases, `reviewStatus: "draft"`, `reviewedBy: null`. Spec 016 task T013 drafts `change-impact.json` and spec 015 task T011 drafts `context-relevance.json`; draft those here only if that task recorded them as open. Start from the seven problems in `docs/evaluation-*.md` and the membership fixture. Tests: `every labelled set matches the schema and minimum case count`, `a set with an unknown metric fails the schema check`, `a set with reviewStatus reviewed and reviewedBy null fails the schema check`.
- [ ] T018 [US3] A human reviews each set, fixes labels, and sets `reviewStatus`, `reviewedBy`, `reviewedAt`. Not an agent task.

## Phase 5: Release docs (US4)

- [ ] T019 [P] [US4] Update `README.md` with `npx speccraft init`, `reverse`, `serve`, `mcp`.
- [ ] T020 [P] [US4] Copy [contracts/release-checklist.md](contracts/release-checklist.md) into `docs/releasing.md` and fix its relative links.
- [x] T021 Update `.gitignore` per plan.md.

## Phase 6: Converge

- [ ] T022 Run `npm test`, `npm run test:coverage`, `npm run bench -- --scale 1000`, `npm run bench:quality`. Push a branch and check all CI jobs are green on all three OSes. Tick the checklist and update the Status line.
