# Tasks: Impact analysis and incremental sync

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)

Tests use `node --test` on a temp copy from `copyFixture()` (`test/helpers/spec-fixture.js`). The fixture links come from spec 014 task T001.

## Analyze (2026-12-16)

Checked against the code before implementation. Resolutions apply to the tasks below.

- A1. Spec 014's compare reads file text (clause matching in `linesOf`, evidence hash checks), and `BabelEvidenceProvider` hashes every symbol, route, test and guard range from `file.content`. Reused cache entries have no content, so: each cache entry also stores `rangeHashes` (`"<line>-<endLine>" -> sha256:…`) for every parsed range, the provider uses them when a file has no content, and the service's `readText` reads a scanned file from disk on demand. A no-change scan reads no file; compare may still read the few files that links point at.
- A2. Changesets have no `targets` field and no `in-review` status (spec 009 schema). A changeset's targets are its operations' `target` values plus the item endpoints of `link` operations. Only `open` changesets are listed.
- A3. `sync({ paths })` is validated by spec 014 but not used. Here it limits the rescan. With no usable cache it falls back to a full walk, since there are no other entries to keep.
- A4. Specs 011 and 019 are not built. Under D-34, T012 and T013 and the changelog part of T014 stay open here.
- A5. The service takes an optional `parserRegistry` so tests can count parse calls. With an injected `evidenceProvider`, sync uses it and skips the cache, as before.
- A6. `tests` in the report lists test files (`isTestFile`), parser test nodes and `test-spec` items reached; start nodes are not listed.

## Phase 1: Scanner and path guard

- [x] T001 Change `scanRepository` in `src/repository-platform.js` to take `{ maxFiles = 10_000, maxFileBytes = 512_000, paths }` and return `truncated`. Export `DEFAULT_SCAN_SETTINGS` and `walkSourceFiles`. Tests: `default cap is 10000`, `maxFiles 3 on 5 files returns 3 files and truncated true`, `paths limits the walk`, `no options matches old output plus truncated false`, `file over maxFileBytes is skipped`.
- [x] T002 Reuse `resolveInsideRoot` from `src/path-guard.js`, created by spec 009 task T003. Do not create or move it. Add one test to `test/path-guard.test.js`: `removed file inside root passes without mustExist` (checks the nearest existing parent).

## Phase 2: Scan cache

- [x] T003 Create `src/scan-cache.js` with `loadScanCache` and `saveScanCache` (temp file and rename). Tests in `test/scan-cache.test.js`: `round-trips a cache`, `missing file returns null`, `corrupt JSON returns null`, `other schemaVersion returns null`, `cache has no file content`.
- [x] T004 Add `incrementalScan`. Tests:
  - `first run parses every file`
  - `unchanged tree reads no file and parses none` (spy on `fs.readFile` through an injected reader)
  - `touched file with same content is hashed, not parsed`
  - `edited file is parsed once`
  - `deleted file is reported removed`
  - `renamed file is removed plus added`
  - `settings change invalidates the cache`
  - `parserVersion change invalidates the cache`
  - `full true ignores the cache`
  - `revision equals scanRepository revision for the same tree`
- [x] T005 Add `createCachingRegistry`. Tests: `returns cached parse for unchanged hash`, `calls real registry for changed hash`, `buildCodeGraph output is equal with and without cache`.

## Phase 3: Incremental sync

- [x] T006 Change `sync` in `src/spec-service.js` to use `incrementalScan`, read `settings.scan` from `project.json`, pass `truncated` to spec 014's compare, and write `scan.json`. `dryRun` writes neither cache. Tests:
  - `second sync on unchanged fixture parses zero files`
  - `sync after one edit parses one file`
  - `sync paths limits the rescan and keeps other entries`
  - `sync full parses every file`
  - `sync result equals full-scan result after an edit` (same `verification.json` apart from `generatedAt`)
  - `maxFiles setting truncates and adds diagnostic`

## Phase 4: Impact and trace

- [x] T007 Add `startNodesForPaths` and `mergeTraversals` to `src/impact.js`. Tests: `changed file starts at file and its symbols`, `removed file starts at link endpoints naming it`, `merge keeps shortest path`, `merge breaks ties by link id`.
- [x] T008 Add `impactFromItem`, `impactFromPaths` and `buildImpactReport`. Tests in `test/impact.test.js`:
  - `impact REQ-0001 lists RULE-0001 WF-0001 API-0001 REQ-0004`
  - `REQ-0004 entry has linkStatus proposed`
  - `impact paths src/membership.js makes REQ-0001 direct via LINK-0004 and reaches REQ-0003 at distance 4`
  - `indirect entries carry a full link path`
  - `tests list holds the zero-balance test`
  - `open changeset targeting REQ-0001 is listed` (add CS item in the temp copy)
  - `rejected link is not followed`
  - `path with no symbols or links appears only in changedCode`
  - `report is byte-identical across two runs`
- [x] T009 Add `impact({ id | paths | changed })` to the service. Tests: `no form gives VALIDATION_FAILED`, `two forms give VALIDATION_FAILED`, `unknown id gives NOT_FOUND`, `../x gives PATH_OUTSIDE_ROOT`, `changed without cache gives no-scan-cache`, `changed after edit reports src/membership.js from scan-cache`, `impact writes no file` (compare directory listing and mtimes before and after).
- [x] T010 Add `trace(id, { depth })`. Tests: `trace REQ-0001 depth 1 lists distance-1 items`, `depth 0 and 9 give VALIDATION_FAILED`, `trace does not follow code imports`.
- [x] T011 Wire CLI `speccraft impact <ID> | --paths a,b | --changed [--json]`. Tests: `impact prints message line`, `impact --json prints report`, `impact with two forms exits with VALIDATION_FAILED code`.
- [x] T012 If spec 011 is built, register MCP tools `spec-impact` (`{ id?, paths? }`) and `spec-trace` (`{ id, depth? }`) through its registry. Otherwise spec 011 registers them (mcp-tools.md §4.7 and §4.6). `changed` stays CLI and service only. Tests: `spec-impact returns the report`, `spec-trace returns the trace`, `spec-impact with changed gives VALIDATION_FAILED`. **Done by spec 011 on 2026-12-16**: `src/mcp-tools.js`, tests in `test/mcp-server.test.js`. `spec-impact` `paths` takes at most 100 entries, the service limit (spec 011 tasks.md A4).

## Phase 5: Labelled set, docs, converge

- [x] T013 If spec 019 is built, add `benchmarks/labelled/change-impact.json` with at least 20 cases (both input forms, two fixtures), in the spec 019 format with `reviewStatus: "draft"`. Add recall and precision to the spec 019 bench, and the incremental-sync timing case (50 changed files on the 10k fixture). Otherwise record the set and the timing case as open in this file; spec 019 task T017 drafts them. **Deferred to spec 019 (D-34).**
  - Done by spec 019 on 2026-12-18 (its tasks T013, T016, T017). `benchmarks/labelled/change-impact.json`: 20 draft cases, 14 on `benchmarks/fixtures/library-app` and 6 on the membership fixture, both input forms. `npm run bench:quality` scores them. First run: recall 0.85 (passes), precision 0.40 (fails the 0.70 target), so SC-004 is not met yet. The incremental-sync timing is metric `incrementalSyncMs` in `npm run bench` (3.7 s at 10k on 2026-12-17; see spec 019 T014). The labels still need a person's review (spec 019 T018).
- [x] T014 Update `docs/user-guide.md`: impact command, `--changed`, `.spec/.cache/scan.json`, `settings.scan`, the new 10,000 default. If spec 019 is built, add the same to `CHANGELOG.md` under `Unreleased`; otherwise record the changelog entry as open in this file.
- [x] T015 Run `npm test` and `git diff --check`. Record the results here.
- [x] T016 (added 2026-12-16) Wire CLI `speccraft trace <ID> [--depth n] [--json]`, which spec 010 cli-commands.md assigns to this spec and T011 missed. Code endpoints in a trace get `type: "code"`, since trace does not parse code. Update FR-011, the plan, the data model and `docs/user-guide.md`. Tests: `trace gives code endpoints type code and no status`, `trace prints count line and one row per node`, `trace --json prints the service result`, `trace exits 2 on bad depth and 3 on unknown id`.

## Status (2026-12-16)

- 15 of 16 tasks done: T001-T012 and T014-T016. Spec 011 did T012 (MCP tools) and added the HTTP routes on 2026-12-16. T013 waits on spec 019 (labelled set and benchmarks), under D-34; see Open items. Code: `src/repository-platform.js` (options, `walkSourceFiles`, `DEFAULT_SCAN_SETTINGS`), new `src/scan-cache.js` and `src/impact.js`, `src/evidence-provider.js` (range-hash fallback, A1), `src/spec-service.js` (incremental `sync`, `impact`, `trace`; `verify` reads the scan cache but does not write it), `src/cli.js` and `src/cli-format.js` (`impact`). Tests: `test/repository-platform.test.js`, `test/path-guard.test.js`, new `test/scan-cache.test.js` and `test/impact.test.js`; the spec 009 stub test in `test/spec-service.test.js` now expects `impact()` to fail validation instead of being a stub.
- Beyond the listed tests: `sync dryRun writes neither cache`, `impact on a deprecated item starts there and notes the status`, `changed after removing a file starts from link endpoints`.
- `links` in the report is every approved or proposed link whose two endpoints were reached. Story 1 lists LINK-0004, which ends at a code node and so is on no reported path; the data model now says so.

## Open items (2026-12-16)

| Item | What is left | Why open | Owner |
| --- | --- | --- | --- |
| T013 labelled set `benchmarks/labelled/change-impact.json` | At least 20 cases, both input forms, two fixtures, `reviewStatus: "draft"`. Gate: recall ≥ 0.80 and precision ≥ 0.70 (SC-004, D-26) | Spec 019 is not built (D-34) | Spec 019 task T017 drafts the set; task T016 scores it |
| T013 incremental sync timing | 50 changed files on the 10k fixture (SC-002) | Spec 019 is not built (D-34) | Spec 019 task T013, metric `incrementalSyncMs` in its data model |
| T014 `CHANGELOG.md` entry | The scan cap is now `settings.scan.maxFiles`, default 10,000, up from a fixed 2,000 | No changelog yet | Spec 019 task T007 |

SC-002 and SC-004 are not measured until the spec 019 items run. When spec 019 does this work, tick T013 here and run `npm run progress`. Update 2026-12-18: both are measured now; see T013.

## Notes

- T014: `docs/user-guide.md` updated, plus the 2,000-file mentions in `docs/platform-specification.md`, `docs/workspace-setup.md`, `docs/semantic-graph-implementation-plan.md` and `docs/product-scope.md`. The changelog entry is in Open items.
- T016: `npm test` 675 tests, 675 pass. The open item for the trace CLI is closed: spec 010's CLI contract already listed `trace <id>` under spec 016.
- T015: `npm test` 671 tests, 671 pass (baseline before this work: 610). Two existing store tests, `list 1000 items` (timing) and `parallel nextId never repeats`, each failed once under full-suite load and passed on rerun, alone and in the full suite; `test/spec-store.test.js` was not changed. `git diff --check` clean. No lint, type-check or build script exists.
