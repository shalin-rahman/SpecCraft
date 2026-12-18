# Tasks: Spec-vs-code comparison

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)

Each task names the tests it adds. All tests use `node --test` and run on a temp copy made with `copyFixture()` from `test/helpers/spec-fixture.js` (spec 009 task T001; it returns `{ dir, cleanup }`).

## Phase 1: Fixture and shared pieces

- [x] T001 Extend `test/fixtures/membership-app/.spec/` (008 tasks T001, the fixture section). Keep every 008 item and LINK-0001 to LINK-0004 as they are. Add these files, all with the 008 fixture defaults (times, `fixture-owner` actor, `source: "human"`, `version: 2` with create and approve history for approved items, `version: 1` for proposed links):

  | ID | Type | Status | Key fields |
  | --- | --- | --- | --- |
  | REQ-0004 | requirement | approved | title "Transactions after closure"; statement "A closed member may create transactions for 30 days after closure." (docs REQ-121); `kind: functional`, `priority: medium`, `actors: ["member"]`; one AC given "a closed member" when "the member creates a transaction within 30 days" then "the transaction is accepted"; `evidence: ["EVD-0004"]` |
  | EVD-0004 | evidence | approved | `kind: "doc"`, `locator: { path: "docs/requirements.md", startLine: 6, endLine: 7 }`, excerpt = REQ-121 statement |
  | EVD-0005 | evidence | approved | `kind: "code"`, `locator: { path: "src/transactions.js", startLine: 3, endLine: 7, symbol: "createTransaction" }` |
  | EVD-0006 | evidence | approved | `kind: "test"`, `locator: { path: "test/membership.test.js", startLine: 5, endLine: 12, symbol: "closes a membership with zero balance" }` |

  | ID | from | type | to | Status | Evidence |
  | --- | --- | --- | --- | --- | --- |
  | LINK-0005 | REQ-0004 | contradicts | REQ-0001 | proposed, confidence 0.7, rationale "REQ-121 lets closed members transact; REQ-104 closes the membership" | EVD-0001, EVD-0004 |
  | LINK-0006 | REQ-0003 | contradicts | `code:src/transactions.js#createTransaction` | proposed, confidence 0.7, rationale "ALLOWED_STATES includes CLOSED" | EVD-0005 |
  | LINK-0007 | REQ-0001 | verified-by | `code:test/membership.test.js` | approved, confidence 1 | EVD-0006 |

  The test link targets the test file, not a test node: test node IDs contain spaces and a colon, which `CODE_REF_PATTERN` rejects. Every `contentHash` is computed with the 008 data model §9.2 (content hash) steps when the file is written. Set counters to `REQ: 4, EVD: 6, LINK: 7`.

  Then update, in the same change:
  - 008 tasks T001 `expected.json`: `sync` becomes `{ "REQ-0001": "partial", "REQ-0002": "missing", "REQ-0003": "contradiction", "REQ-0004": "contradiction", "undocumented": ["code:src/membership.js#reopenMembership", "code:src/membership.js#requestClosure", "code:src/routes.js#POST /members/:id/reopen", "code:src/routes.js#POST /members/:id/transactions"] }`.
  - The 008 test "fixture store is valid": `listItems()` returns 13 items, `listLinks()` returns 7.

  Test: `fixture loads with no validation errors` (store `listItems` and `listLinks` return every file; no `STORE_CORRUPT`).
  *Done 2026-12-16. Also updated, because the new IDs and the REQ-0001/REQ-0004 contradiction change their results: the next-ID literals in `test/changesets.test.js`, `test/cli.test.js`, `test/lifecycle.test.js` and `test/spec-service.test.js`; fixture counts in `test/spec-service.test.js` and `test/cli.test.js`; `test/review-service.test.js` (REQ-0004 is scored); `test/cli-review.test.js` (`validate` now exits 10 at `high`); and `test/helpers/reverse-fixture.js` plus `test/brownfield.test.js` "writes order" (reverse reuses EVD-0006 for the test candidate).*
- [x] T002 Add `entity`, `actor`, `data-contract`, `clarification` to `nodeTypes` in `src/knowledge-graph.js`. Test in `test/knowledge-graph.test.js`: `accepts new item node types`.
  *Done 2026-12-16.*
- [x] T003 No parser work here. Spec 013 (data model §1, parser changes, and §2, the evidence provider) adds symbol `endLine`, route tables and the `exported` flag, and its tasks T001 to T005 test them. This spec calls `BabelEvidenceProvider.scan` from `src/evidence-provider.js` and reads `facts.scan`, `facts.codeGraph` and `facts.symbols`. If spec 013 has not landed, stop: 014 depends on it (build order D-22).

  *Checked 2026-12-16: spec 013 is in place; 014 reuses `BabelEvidenceProvider`.*
## Phase 2: Spec graph

- [x] T004 Create `src/spec-graph.js` with `buildSpecGraph` as in data-model "Spec graph". Tests in `test/spec-graph.test.js`:
  - `maps item types to node types`
  - `prefixes code nodes and copies code edges`
  - `drops rejected links`
  - `keeps lowest LINK id on duplicate and reports it`
  - `adds stale placeholder for missing code endpoint`
  - `throws STORE_CORRUPT on missing item endpoint`
  - `filters by includeStatuses and includeLinkStatuses`

  *Done 2026-12-16; also `verification state replaces approved` and `fixture builds with its code graph`.*
## Phase 3: Classification

- [x] T005 Implement `extractTerms`, `splitClauses`, `requirementClauses`, `matchClause` in `src/spec-vs-code.js`. Tests in `test/spec-vs-code.test.js`:
  - `splits camelCase and drops stopwords`
  - `strips one suffix only when 4 chars remain` (`closing → clos`, `uses → uses`)
  - `maps zero to 0`
  - `uses rule condition over statement` (RULE-0001 gives clauses `balance = 0` and `officer approval recorded`)
  - `matches clause at 0.6 threshold` (2 of 3 matched, 1 of 3 not)
  - `single-term clause needs that term`
  *Done 2026-12-16.*
- [x] T006 Implement `findInvertedGuards` (H2). Tests: `flags === guard that throws`, `flags guard that returns false within 3 lines`, `ignores !== and > guards`, `ignores guard whose block does not reject`.
  *Done 2026-12-16; also `string values must match too`.*
- [x] T007 Implement `classifyRequirement` in the data-model order. Tests:
  - `fixture REQ-0001 is partial with unmatched officer clause` (reasons `["unmatched-clause"]`, implementation LINK-0004, tests LINK-0007, `contradictions` lists REQ-0004 via LINK-0005)
  - `fixture REQ-0002 is missing with no candidates`
  - `fixture REQ-0003 is contradiction via H1 code link LINK-0006`
  - `fixture REQ-0004 is contradiction via H1 and REQ-0001 lists it`
  - `requirement with all clauses matched and a test link is covered`
  - `matched clauses without a test link is partial with no-test`
  - `proposed implementation link does not cover` (listed in `candidates`)
  - `no clauses and no candidates is unverifiable`
  - `changed function body makes REQ-0001 stale with EVD-0003 hashes`
  - `deleted file makes requirement stale with endpoint-missing`
  *Done 2026-12-16; also `a test link to a non-test file does not count`, `exported symbols that share the title terms are candidates` and `H2 inverted guard makes a contradiction`.*
- [x] T008 Implement `findUndocumented`. Tests: `fixture reports the four expected entries` (equals `expected.json` `sync.undocumented`: `reopenMembership`, `requestClosure`, and the reopen and transactions routes; the close route is documented by the EVD-0002 locator, `createTransaction` by LINK-0006), `method of linked class is documented`, `file-level link documents its symbols`, `evidence locator overlap documents symbol`, `test files never reported`, `non-exported helper not reported`.
  *Done 2026-12-16.*
- [x] T009 Implement `compareSpecToCode`: sorting, summary, verification state, redaction of excerpts, truncated-scan handling. Tests: `two runs are byte-identical apart from generatedAt`, `truncated scan marks missing as uncertain and lowers severity`, `secret in excerpt is redacted`.

  *Done 2026-12-16. `scanRepository` now returns `truncated` (test in `test/repository-platform.test.js`).*
## Phase 4: Service, CLI, MCP

- [x] T010 Add `sync({ paths, full, dryRun, idempotencyKey })` to `src/spec-service.js`: scan through the evidence provider, build the code graph, run `compareSpecToCode`, write the cache, build `sync.*` drafts and call `recordFindings` from `src/findings.js` (data model "Findings"), append one audit record with `operation: "sync"`. Tests in `test/spec-vs-code.service.test.js`:
  - `sync writes cache and one audit record`
  - `sync dryRun writes nothing and returns planned writes`
  - `same idempotencyKey returns the first result without a second audit record`
  - `sync records findings with stable fingerprints` (second run updates, does not add)
  - `sync works without a findings writer and adds a diagnostic`
  - `sync without a store returns STORE_NOT_INITIALIZED` (empty temp directory, nothing written)
  - `sync path outside root returns PATH_OUTSIDE_ROOT` (`paths: ["../x"]`, nothing written)
  - `sync missing path returns NOT_FOUND` (`paths: ["src/none.js"]`)
  *Done 2026-12-16, with `findingsWriter` as a `createSpecService` option (null skips findings). Also `undocumented route findings target the route file` (data-model implementation notes).*
- [x] T011 Add `verify({ failOn })`. Tests: `verify on fixture fails at high`, `verify passes with failOn none`, `verify rejects unknown failOn with VALIDATION_FAILED`, `verify appends no audit record and no findings`, `verify returns report when cache write fails`.
  *Done 2026-12-16; also `verify without a store returns STORE_NOT_INITIALIZED`.*
- [x] T012 Wire CLI `speccraft sync [--full] [--paths a,b] [--json] [--dry-run]` and `speccraft verify [--fail-on high] [--json]` through spec 010's command table. Tests: `verify exits 10 on fixture`, `verify exits 0 on fixed fixture` (the fixed fixture, in a temp copy, adds an `officerApproval` check to `closeMembership`, rejects LINK-0005 and LINK-0006, and deprecates REQ-0002, REQ-0003 and REQ-0004), `sync --json prints the report`.
  *Done 2026-12-16 in `test/cli-sync.test.js`; also `verify rejects an unknown --fail-on` and `sync --dry-run writes nothing`. On the fixed fixture REQ-0001 is `stale` (medium): the added check changes `closeMembership`, so EVD-0003 no longer matches.*
- [x] T013 If spec 011 is built, register MCP tool `spec-sync-run` with input `{ full?, paths?, dryRun?, idempotencyKey? }` through its registry; otherwise 011 registers it (mcp-tools.md §4.19). Test: `spec-sync-run returns the sync result`. **Deferred to spec 011 (D-34).** *Done 2026-12-18: registered by spec 011 in `src/mcp-tools.js`; the named test is in `test/mcp-server.test.js`.*
  *Not done 2026-12-16: spec 011 is not built, so 011 registers `spec-sync-run`.*

## Phase 5: Labelled sets, docs, converge

- [x] T014 If spec 019 is built, add `benchmarks/labelled/req-to-impl.json` and `req-to-test.json` in spec 019's format: at least 20 requirement entries each over the fixture and one second sample repo, with the expected link keys (019 data model, "Sets, keys and gates": `<REQ-ID>->code:<path>#<symbol>` and `<REQ-ID>->code:<test file path>`). Cases may set their own `fixture`. Agents leave `reviewStatus: "draft"`; only a person marks a set reviewed. Otherwise record the sets as open in [checklists/requirements.md](checklists/requirements.md). **Deferred to spec 019 (D-34).**
  - Done by spec 019 on 2026-12-18 (its task T017): 20 draft cases in each set, 16 on `benchmarks/fixtures/library-app` and 4 on the membership fixture. First run: req-to-impl precision 0.92, recall 0.61; req-to-test precision 1.00, recall 0.57 (report only). The misses are requirements with no link: sync suggests code by title words against function names, so "No renewal of reserved books" gets `reserveBook` and "Fine cap per loan" gets nothing, and no test is suggested at all. The labels still need a person's review (spec 019 T018).
  *Not done 2026-12-16: spec 019's labelled-set format and scorer (019 T015-T017) are not built. Recorded as open in [checklists/requirements.md](checklists/requirements.md).*
- [x] T015 Update `docs/user-guide.md` with `sync` and `verify`, the six classes, `--fail-on`, and the limits: term matching, not semantic proof.
  *Done 2026-12-16: `docs/user-guide.md` "Compare the spec with the code"; also `docs/workspace-setup.md` and the 014 rows in `docs/product-scope.md`.*
- [x] T016 Run `npm test` and `git diff --check`. Update this list with results.
  *2026-12-16: `npm test` passed 610 of 610 (543 before this spec). `git diff --check` is clean.*