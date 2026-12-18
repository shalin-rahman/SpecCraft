# Tasks: Token-budgeted context compiler

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)

Tests use `node --test` on a temp copy from `copyFixture()` (`test/helpers/spec-fixture.js`). The fixture links come from spec 014 task T001.

## Analyze (2026-12-16)

Checked against the code after specs 014 and 016.

- A1. Code line ranges. The traversal graph has no code graph (approved items and links only), so code endpoints are bare names. Line ranges, kind and test-ness come from the code graph that `codeFacts` returns (spec 016 incremental scan, read-only: the scan cache is read, never written). A code ref whose symbol is not in the code graph but whose file is readable gets freshness `stale` (0.5); items are always `current`, since verification staleness is already in `STATUS_WEIGHT`.
- A2. Excerpts are read only for files the scan includes (source extensions, ignore list, size cap), through `resolveInsideRoot` with `mustExist`. A link to any other path (`.env`, a binary, a file over the size cap) is kept as a reference with `reason: "file-unavailable"`. This keeps a link from pulling a secrets file into a package.
- A3. Code nodes carry no confidence, so they use 1; the link weight already scores the hop. `STATUS_WEIGHT` for `unverified` (approved, not covered by code) is 1, the same as `approved`.
- A4. Verification states come from `.spec/.cache/verification.json` `verificationState` only when its `storeRevision` matches the store; otherwise `verification: "not-run"` and every approved item weighs 1.
- A5. Budget arithmetic is integer: `usableBudget = floor(9 × budget / 10)`; `minimumBudget` is the smallest budget ≥ 200 whose usable budget holds the mandatory sections. Selection counts characters of the whole rendered text, separators included, so `estimatedTokens` is exact for the estimate.
- A6. A code excerpt is fenced with one more backtick than the longest backtick run inside it (at least three), so repository text cannot close the fence. Item blocks pass through `redactSecrets` as well as code.
- A7. Section rules: `test-spec` items and code refs in a test file (`isTestFile`) go to `tests`; other code refs to `code`; every other item, including rules past distance 1, to `related`. Constraints are approved rules linked from the target by `governed-by`, `constrained-by` or `requires`.
- A8. A non-approved target joins the graph as itself; other non-approved items stay out. Conflicts may show a proposed item, with its status.
- A9. `BUDGET_TOO_SMALL` in product scope §5 says "the target item alone"; this spec makes it the target, open conflicts and constraints. Product scope is updated to match.
- A10. Specs 011 and 019 are not built. Under D-34, T010 (MCP tool) and T011 (labelled set) are deferred.

## Phase 1: Shared pieces

- [x] T001 Reuse `resolveInsideRoot(root, input, { mustExist })` from `src/path-guard.js`, which spec 009 task T003 creates. Do not create or move it here. Add to `test/path-guard.test.js`: `code excerpt path with ../ is rejected with PATH_OUTSIDE_ROOT`, `missing excerpt file with mustExist gives NOT_FOUND`.
- [x] T002 Create `src/token-estimate.js` exporting `estimateTokens(text) = Math.ceil(text.length / 4)` (product scope §6.11, the token estimate). This spec owns it. Tests in `test/token-estimate.test.js`: `estimates 0 for empty and 1 for 1-4 chars`, `estimates 2 for 5 chars`, `counts characters not bytes for non-ASCII text`.

## Phase 2: Scoring and selection

- [x] T003 Add the weight constants and `scoreReached` to `src/context-compiler.js`. Tests in `test/context-compiler.test.js`:
  - `distance 1 governed-by approved scores 1.0`
  - `path score uses the weakest link`
  - `stale freshness halves the score`
  - `unknown link type uses 0.4`
  - `best path wins for item reached twice`
  - `task boost raises matching item only`
- [x] T004 Add `collectConflicts` and `collectConstraints`. Tests: `proposed contradicts link is an open conflict`, `rejected link is not a conflict`, `conflict with deprecated item is ignored`, `open contradiction finding is a conflict`, `constraints are distance-1 rules only`.
- [x] T005 Add `renderItem` and `renderCode`. Tests: `code excerpt is fenced and labelled untrusted`, `excerpt is cut to 60 lines`, `secret in excerpt is redacted`, `missing file gives reference-only block`, `path outside root gives reference-only block`.
- [x] T006 Add `selectWithinBudget`. Tests: `skips an item that does not fit and adds a smaller later one`, `drops under MIN_SCORE with below-min-score`, `throws BUDGET_TOO_SMALL with minimumBudget when mandatory does not fit`, `code item falls back to reference when excerpt does not fit`.
- [x] T007 Add `compileContextPackage`, including the `RangeError` depth retry. Tests:
  - `AC-08 REQ-0001 at 2000 stays under budget`
  - `AC-08 every reached item is included or dropped with a reason`
  - `AC-08 open conflict REQ-0004 always included`
  - `AC-08 two runs are byte-identical`
  - `manifest has no timestamp fields`
  - `too many nodes retries at lower depth and sets truncatedDepth` (build a graph over 5000 nodes in memory)
  - `non-approved target is allowed and shown with its status`
  - `never over budget for 200 random budgets` (seeded generator, budgets 200 to 20000)

## Phase 3: Service, CLI, MCP

- [x] T008 Add `buildContext({ target, task, budget })` to `src/spec-service.js`. Load items, links, open findings and the verification cache; read code through `resolveInsideRoot`. Tests: `unknown target gives NOT_FOUND`, `budget 199 gives VALIDATION_FAILED`, `budget 1.5 gives VALIDATION_FAILED`, `missing budget uses defaultBudget 4000`, `missing verification cache sets verification not-run`.
- [x] T009 Wire CLI `speccraft context <ID> [--budget N] [--task "..."] [--format md|json]`. Tests: `context --format json prints the manifest`, `context --format md prints rendered only`, `context with small budget exits with BUDGET_TOO_SMALL code`.
- [x] T010 If spec 011 is built, register MCP tool `spec-context-build` with input `{ target, budget?, task? }` through its registry. Otherwise spec 011 registers it (mcp-tools.md §4.8, the context tool). `format` is CLI only. Tests: `spec-context-build returns the manifest`, `spec-context-build with budget 100 gives VALIDATION_FAILED`. **Deferred to spec 011 (D-34).** *Done 2026-12-18: registered by spec 011 in `src/mcp-tools.js`; both named tests are in `test/mcp-server.test.js`.*

## Phase 4: Labelled set, docs, converge

- [x] T011 If spec 019 is built, add `benchmarks/labelled/context-relevance.json` with at least 20 cases over two fixtures, in the spec 019 format with `reviewStatus: "draft"`, and add the relevance and false-inclusion measures to the spec 019 bench. Otherwise record both as open in this file; spec 019 task T017 drafts them. **Deferred to spec 019 (D-34).**
  - Done by spec 019 on 2026-12-18 (its tasks T016, T017): 20 draft cases, 14 on `benchmarks/fixtures/library-app` and 6 on the membership fixture, scored by `npm run bench:quality`. First run: relevance 0.78 (fails the 0.80 target; unlinked code such as `payFine` for REQ-0005 is never included), false inclusion 0.10 (passes). The labels still need a person's review (spec 019 T018).
- [x] T012 Update `docs/user-guide.md`: the context command, budget margin, dropped list, untrusted-content marking, and that `/api/context` still uses the old search until spec 011.
- [x] T013 Run `npm test` and `git diff --check`. Record the results here.

## Status (2026-12-16)

- T001-T009, T012 and T013 done. Code: new `src/context-compiler.js` and `src/token-estimate.js`; `src/spec-service.js` (`buildContext` replaces the stub; read-only); `src/cli.js` and `src/cli-format.js` (`context`, with `--format` passed to the formatter). Tests: new `test/context-compiler.test.js` and `test/token-estimate.test.js`, two cases in `test/path-guard.test.js`; the stub test in `test/spec-service.test.js` now checks a spec 017 stub and expects `buildContext({})` to fail validation.
- Beyond the listed tests: `code node uses status weight 0.9`, `excerpt fence is longer than any backtick run inside it`, `item block shows status, acceptance and the link path`, `minimum budget is the smallest whose usable budget holds the tokens`, `other non-approved items are not reached`, `context reads no file outside the scanned sources` (an approved link to `.env`), `context writes no file`. `path outside root gives reference-only block` goes through the service with an approved link to a real file outside the root.
- On the fixture, REQ-0001 at 2000 gives 7 items in about 690 tokens; at 400 it keeps target, conflict and constraint and drops 4 as `over-budget`; at 200 it fails with `minimumBudget` 366.

## Open items (2026-12-16)

| Item | Why open | Owner |
| --- | --- | --- |
| T010 MCP tool `spec-context-build` | Spec 011 is not built (D-34) | Spec 011, [mcp-tools.md](../011-mcp-http-adapters/contracts/mcp-tools.md) §4.8 |
| `/api/context` still uses `compileRepositoryContext` | FR-011 keeps it until the HTTP adapter is rebuilt | Spec 011 (plan decision 7) |
| T011 labelled set `benchmarks/labelled/context-relevance.json`, relevance ≥ 0.80 and false inclusion ≤ 0.15 (SC-002) | Spec 019 is not built | Spec 019 task T017 drafts the set; task T016 scores it |
| SC-003 timing, under 2 s on the 10k-file fixture | Spec 019 is not built | Spec 019 task T013 |
| Weights review after the first relevance run (checklist) | Needs SC-002 numbers | Spec 019, then a dated note in [plan.md](plan.md) |
| Verification states after `sync` | `sync` writes findings after computing `verification.json`, so its `storeRevision` never matches and context reports `not-run` until `verify` runs. Documented, not changed | Spec 014, if the cache should match after `sync` |

SC-002 and SC-003 are not measured until the spec 019 items run. SC-001 and SC-004 hold in the tests above.

## Notes

- T012: `docs/user-guide.md` has a "Build context for an agent" section and the available-commands line lists `context`; the `/api/context` note says it still uses substring search. `docs/product-scope.md`: the 015 status row and the `BUDGET_TOO_SMALL` wording (A9).
- T013: `npm test` 725 tests, 725 pass (before this spec: 675, plus 2 tracker tests added the same day). `git diff --check` clean. No lint, type-check or build script exists.
