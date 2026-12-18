# Tasks: Release packaging and quality gates

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md), [contracts/](contracts/)
**Format**: `[ID] [P?] [Story] Description`.

## Phase 1: Package (US1)

- [x] T001 [US1] Add `LICENSE` at the repository root and set `license` in `package.json` to match. Done by the main session, not by this feature's implementer.
- [x] T002 [US1] Remove `"private": true` from `package.json`. Done by the main session, not by this feature's implementer.
- [x] T003 [US1] Update `package.json` per [contracts/package-json.md](contracts/package-json.md): `bin`, `exports`, `files`, `engines` `"node": ">=22"` (decision D-25, today `>=20`), scripts, `repository`. Also change "Node.js 20 or newer" in `README.md` to 22.
  - Done 2026-12-18. `test:unit` removed (it globbed into `test/fixtures/`); `docs/workspace-setup.md` updated. `engines` also changed in `package-lock.json`. Node 22 is now stated in `README.md`, `CONTRIBUTING.md`, `docs/project-standards.md` and `docs/workspace-setup.md`. `files` lists `web/review/`, which spec 018 has not created yet; the pack test requires it only once `web/review/index.html` exists.
- [x] T004 [US1] Create `src/index.js` exporting `createSpecService`, `SpecError`, `ERROR_CODES`, `version`.
  - Done 2026-12-18. `import("speccraft")` from an installed tarball exposes `ERROR_CODES`, `SpecError`, `createSpecService`, `version`.
- [x] T005 [US1] Add the Node version check to `bin/speccraft.js`. Tests in `test/package.test.js`:
  - `package.json has bin exports files and no private flag`
  - `npm pack --dry-run lists bin src web/review styles.css LICENSE README.md CHANGELOG.md`
  - `npm pack --dry-run lists nothing from test specs docs benchmarks or .spec`
  - `src/index.js exports createSpecService SpecError and version`
  - `version equals package.json version`
  - `bin/speccraft.js --version prints the version and exits 0`
  - `package.json engines node is >=22`
  - `node version check rejects 21.9.0 and accepts 22.0.0` (export `checkNodeVersion(version)` from `bin/speccraft.js` or a helper)
  - Done 2026-12-18. `checkNodeVersion` lives in new `src/node-version.js`; `bin/speccraft.js` checks first and then loads `src/cli.js` with a dynamic import, so an old Node prints the message instead of failing on newer APIs. The pack tests also refuse `scripts/`, `config/` and `.env` files. The coverage message in `scripts/run-tests.js` now matches the spec edge case.
- [x] T006 [US1] Create `scripts/run-tests.js` per the contract. Test `run-tests lists only test/*.test.js files` by exporting `listTestFiles(dir)` and calling it on a temp folder that contains `a.test.js`, `fixtures/b.js` and `helper.js`.
- [x] T007 [P] [US1] Create `CHANGELOG.md` with an `Unreleased` section listing specs 008 to 019 by name. Under spec 016, note the changed default: a scan now reads up to 10,000 files (`settings.scan.maxFiles`), up from a fixed 2,000 (recorded as open in spec 016 task T014).
  - Done 2026-12-18. Also lists specs 020 to 022, marks spec 018 as not built, and notes the Node 22 requirement and the removed `test:unit` script.

## Phase 2: CI (US2)

- [x] T008 [US2] Create `test/support/block-network.js` and `test/block-network.test.js` per [contracts/ci-workflows.md](contracts/ci-workflows.md). Tests: `blocks fetch to example.com`, `blocks net.connect to 93.184.216.34`, `allows a server on 127.0.0.1`.
  - Done 2026-12-18. Two changes from the contract, both recorded in contracts/ci-workflows.md: DNS lookups of IP literals are allowed (a server binding `0.0.0.0` looks one up; the first offline run failed `refuses non-loopback host without tokens` on it), and the test file always runs instead of waiting for `SPECCRAFT_OFFLINE_TEST`. Offline run of the whole suite on Windows, Node 26.15.0, with the blocker loaded into every process: 920 tests, 920 pass.
- [x] T009 [US2] Create `.github/workflows/ci.yml` with jobs `test`, `coverage`, `offline`, `bench`, `quality`.
  - Created 2026-12-18; not run on GitHub yet (T022). The pack step uses `npx --yes --package <tgz> speccraft`, because plain `npx <tgz>` hung locally with npm 11.21.3 on Windows. The local check of the `--package` form printed `0.1.0` and exited 0. The offline job passes the blocker as an absolute `file:` URL and runs `node scripts/run-tests.js`. With the current draft labels the `quality` job fails (see T017).
- [x] T010 [US2] Run `npm run test:coverage` locally on Node 22.8+. If below 85%, add tests to the lowest-covered `src/` modules until it passes. List what was added in the PR.
  - Done 2026-12-18 on Node 26.15.0: `npm run test:coverage` passes, 95.29% of lines in `src/` (branches 84.80%, functions 93.80%). No tests needed adding.
- [x] T011 [US4] Create `.github/workflows/release.yml` with the tag and version check.
  - Created 2026-12-18; not run yet. Checks the tag against `package.json`, runs `npm test`, `npm run test:coverage` and `npm run bench:quality -- --release`, then publishes with provenance. Needs the repository secret `NPM_TOKEN`; `docs/releasing.md` lists that.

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
  - 2026-12-18, after D-44 (`contextMs` is now the p95 of 50 builds): `scanFullMs` 40,645, `scanPeakRssMb` 409, `incrementalSyncMs` 4,228, `readP95Ms` 154.1, `mcpP95Ms` 48.6, `contextMs` 10,999 (fail; slowest `contextMaxMs` 11,253), `contextOverBudget` 0, `storeWriteListMs` 1,025. Every other gate passed. Context builds timed alone on the same fixture took about 14 s for the first and 1.5–1.7 s after, so the 10k numbers swing with disk cache. Each build rescans the whole repository; [spec 029](../029-context-build-cache/spec.md) removes that. Not committed as a baseline.

## Phase 4: Quality scoring (US3)

- [x] T015 [US3] Create `benchmarks/adapters.js` with one adapter per set.
  - Done 2026-12-18. See the as-built notes in data-model.md: `req-to-impl` also scores the candidates `sync` suggests, since approved links alone would repeat the labels.
- [x] T016 [US3] Create `benchmarks/score.js`. Tests in `test/benchmark-score.test.js` with tiny in-test sets:
  - `finding precision sums over the three finding sets`
  - `impact recall and precision sum over cases and gate at 0.80 and 0.70`
  - `a case fixture overrides the set fixture`
  - `context relevance is recall of mustInclude`
  - `false inclusion counts irrelevant over included`
  - `neutral items count only in the false inclusion denominator`
  - `release mode fails on a draft set`
  - `score exits 1 when a gated target is missed`
  - Done 2026-12-18. `benchmarks/score.js` validates every set before running, writes per-case `missing` and `unexpected` keys to the results file for the reviewer, and has `--set <name>` to score one set. Each case runs in a fresh temporary copy of its fixture. New `benchmarks/fixture-store.js` builds a fixture's store from its `store.json`. The tests are in `test/benchmark-score.test.js`; the fixture-override test runs the real `runCase` on both fixtures. A full run takes about 100 s.
- [x] T017 [P] [US3] Draft the labelled sets in data-model.md that no other spec drafts, with at least the minimum cases, `reviewStatus: "draft"`, `reviewedBy: null`. Spec 016 task T013 drafts `change-impact.json` and spec 015 task T011 drafts `context-relevance.json`; draft those here only if that task recorded them as open. Start from the seven problems in `docs/evaluation-*.md` and the membership fixture. Tests: `every labelled set matches the schema and minimum case count`, `a set with an unknown metric fails the schema check`, `a set with reviewStatus reviewed and reviewedBy null fails the schema check`.
  - Drafted 2026-12-18 by an agent; all eight sets are `draft` with `reviewedBy: null`. Case counts: ambiguity 20 (10/10), incompleteness 15 (8 incomplete, 7 complete), contradiction 20 (10/10), req-to-impl 20, req-to-test 20 (5 each added the same day for spec 014 T014, with 5 more library requirements), change-impact 20 (8 ID and 6 path cases on library-app, 4 and 2 on membership-app), brownfield 30 (9 library files without a spec, 4 membership files with its spec, 17 small inline files), context-relevance 20 (14 library, 6 membership). New fixture `benchmarks/fixtures/library-app`. The labels say what a careful reviewer would expect, not what the tool produces now. First run (Windows, Node 26.15.0): finding precision 0.90 PASS, candidate precision 0.89 and recall 0.93 PASS, impact recall 0.85 PASS, impact precision 0.40 FAIL, context relevance 0.78 FAIL, false inclusion 0.10 PASS; req-to-impl precision 1.00 / recall 0.77, req-to-test 1.00 / 0.80 (report only); with 20 cases each, 0.92 / 0.61 and 1.00 / 0.57. Main misses: `impact` spreads through the shared workflow and shared code (a change to REQ-0001 also flags the renewal and return items); `buildContext` adds no unlinked code; contradiction recall is 0.30 (7 of 10 conflicting pairs not found). The schema tests are in `test/benchmark-score.test.js`.
  - 2026-12-18, after spec 023 (D-39): impact precision 0.59, recall 0.85, so the impact gate still fails on precision. Scoring one link hop instead of two gives 0.92 / 0.61. The draft labels disagree with each other on depth: imp-009 (`src/loans.js`) expects the rules, workflow and APIs two hops out, while imp-014 (`test/loans.test.js`, which tests that file), imp-011 (`src/dates.js`) and every item-ID case expect direct neighbours only. T018 should settle which depth the labels mean; the gate is then checked again (spec 023 SC-001).
  - 2026-12-18, after spec 024 (D-40): context relevance 0.86 (was 0.78), false inclusion 0.09. Full run: every gate passes except impact precision 0.59.
- [ ] T018 [US3] A human reviews each set, fixes labels, and sets `reviewStatus`, `reviewedBy`, `reviewedAt`. Not an agent task.
  - 2026-12-18: the owner reviews all eight sets before 0.1.0 (D-57). In `change-impact.json`, labels mean "direct plus one hop" (D-39): item-ID cases add the items two stored links away; path cases keep items reached within two links. After the review, rerun `npm run bench:quality` and record the numbers here and in spec 023 T006.

## Phase 5: Release docs (US4)

- [x] T019 [P] [US4] Update `README.md` with `npx speccraft init`, `reverse`, `serve`, `mcp`.
  - Done 2026-12-18. The README says the package is not on npm yet and keeps the checkout steps until it is.
- [x] T020 [P] [US4] Copy [contracts/release-checklist.md](contracts/release-checklist.md) into `docs/releasing.md` and fix its relative links.
  - Done 2026-12-18. Also lists the `NPM_TOKEN` secret as a first-release step.
- [x] T021 Update `.gitignore` per plan.md.

## Phase 6: Converge

- [ ] T022 (2026-12-18: once this is green, the owner publishes the placeholder `speccraft@0.0.1` by hand to hold the name, D-58; 0.1.0 follows T018.) Run `npm test`, `npm run test:coverage`, `npm run bench -- --scale 1000`, `npm run bench:quality`. Push a branch and check all CI jobs are green on all three OSes. Tick the checklist and update the Status line.
