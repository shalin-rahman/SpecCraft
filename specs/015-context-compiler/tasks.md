# Tasks: Token-budgeted context compiler

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)

Tests use `node --test` on a temp copy from `copyFixture()` (`test/helpers/spec-fixture.js`). The fixture links come from spec 014 task T001.

## Phase 1: Shared pieces

- [ ] T001 Reuse `resolveInsideRoot(root, input, { mustExist })` from `src/path-guard.js`, which spec 009 task T003 creates. Do not create or move it here. Add to `test/path-guard.test.js`: `code excerpt path with ../ is rejected with PATH_OUTSIDE_ROOT`, `missing excerpt file with mustExist gives NOT_FOUND`.
- [ ] T002 Create `src/token-estimate.js` exporting `estimateTokens(text) = Math.ceil(text.length / 4)` (product scope §6.11, the token estimate). This spec owns it. Tests in `test/token-estimate.test.js`: `estimates 0 for empty and 1 for 1-4 chars`, `estimates 2 for 5 chars`, `counts characters not bytes for non-ASCII text`.

## Phase 2: Scoring and selection

- [ ] T003 Add the weight constants and `scoreReached` to `src/context-compiler.js`. Tests in `test/context-compiler.test.js`:
  - `distance 1 governed-by approved scores 1.0`
  - `path score uses the weakest link`
  - `stale freshness halves the score`
  - `unknown link type uses 0.4`
  - `best path wins for item reached twice`
  - `task boost raises matching item only`
- [ ] T004 Add `collectConflicts` and `collectConstraints`. Tests: `proposed contradicts link is an open conflict`, `rejected link is not a conflict`, `conflict with deprecated item is ignored`, `open contradiction finding is a conflict`, `constraints are distance-1 rules only`.
- [ ] T005 Add `renderItem` and `renderCode`. Tests: `code excerpt is fenced and labelled untrusted`, `excerpt is cut to 60 lines`, `secret in excerpt is redacted`, `missing file gives reference-only block`, `path outside root gives reference-only block`.
- [ ] T006 Add `selectWithinBudget`. Tests: `skips an item that does not fit and adds a smaller later one`, `drops under MIN_SCORE with below-min-score`, `throws BUDGET_TOO_SMALL with minimumBudget when mandatory does not fit`, `code item falls back to reference when excerpt does not fit`.
- [ ] T007 Add `compileContextPackage`, including the `RangeError` depth retry. Tests:
  - `AC-08 REQ-0001 at 2000 stays under budget`
  - `AC-08 every reached item is included or dropped with a reason`
  - `AC-08 open conflict REQ-0004 always included`
  - `AC-08 two runs are byte-identical`
  - `manifest has no timestamp fields`
  - `too many nodes retries at lower depth and sets truncatedDepth` (build a graph over 5000 nodes in memory)
  - `non-approved target is allowed and shown with its status`
  - `never over budget for 200 random budgets` (seeded generator, budgets 200 to 20000)

## Phase 3: Service, CLI, MCP

- [ ] T008 Add `buildContext({ target, task, budget })` to `src/spec-service.js`. Load items, links, open findings and the verification cache; read code through `resolveInsideRoot`. Tests: `unknown target gives NOT_FOUND`, `budget 199 gives VALIDATION_FAILED`, `budget 1.5 gives VALIDATION_FAILED`, `missing budget uses defaultBudget 4000`, `missing verification cache sets verification not-run`.
- [ ] T009 Wire CLI `speccraft context <ID> [--budget N] [--task "..."] [--format md|json]`. Tests: `context --format json prints the manifest`, `context --format md prints rendered only`, `context with small budget exits with BUDGET_TOO_SMALL code`.
- [ ] T010 If spec 011 is built, register MCP tool `spec-context-build` with input `{ target, budget?, task? }` through its registry. Otherwise spec 011 registers it (mcp-tools.md §4.8, the context tool). `format` is CLI only. Tests: `spec-context-build returns the manifest`, `spec-context-build with budget 100 gives VALIDATION_FAILED`.

## Phase 4: Labelled set, docs, converge

- [ ] T011 If spec 019 is built, add `benchmarks/labelled/context-relevance.json` with at least 20 cases over two fixtures, in the spec 019 format with `reviewStatus: "draft"`, and add the relevance and false-inclusion measures to the spec 019 bench. Otherwise record both as open in this file; spec 019 task T017 drafts them.
- [ ] T012 Update `docs/user-guide.md`: the context command, budget margin, dropped list, untrusted-content marking, and that `/api/context` still uses the old search until spec 011.
- [ ] T013 Run `npm test` and `git diff --check`. Record the results here.
