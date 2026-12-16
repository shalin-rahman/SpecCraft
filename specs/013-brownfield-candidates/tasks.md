# Tasks: Brownfield candidates with evidence

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)
**Status**: Done 2026-12-16 except T010 (waits for 011) and T011 (waits for 019)
**Prerequisite**: spec 008, 009 and 010 tasks done (store, service with `ctx.captureEvidence`, `test/helpers/spec-fixture.js` with `copyFixture`, `snapshotSpec`, `FIXED_CLOCK`, `HUMAN`, `AGENT_A`, `writeAgents`; CLI command table and `test/helpers/cli.js`).

Service tests use `createSpecService({ root: dir, clock: FIXED_CLOCK, actor })` on `const { dir, cleanup } = copyFixture()`.

## Fixture result, worked out by hand

The fixture in `test/fixtures/membership-app` (008 tasks, fixture section) gives this on a first full run:

| Fact | Key | Outcome |
| --- | --- | --- |
| route `POST /members/:id/close` | `api\|src/routes.js#POST /members/:id/close` | skipped `covered`, `by: ["API-0001"]` |
| route `POST /members/:id/reopen` | `api\|src/routes.js#POST /members/:id/reopen` | `api` candidate, path `/members/{id}/reopen`, confidence 0.5 |
| route `POST /members/:id/transactions` | `api\|src/routes.js#POST /members/:id/transactions` | `api` candidate, path `/members/{id}/transactions`, confidence 0.5 |
| `requestClosure` | `requirement\|src/membership.js#requestClosure` | requirement candidate, title `Request closure`, confidence 0.4 |
| `closeMembership` | `requirement\|src/membership.js#closeMembership` | skipped `covered`, `by: ["LINK-0004"]` |
| `reopenMembership` | `requirement\|src/membership.js#reopenMembership` | requirement candidate, title `Reopen membership` |
| `createTransaction` | `requirement\|src/transactions.js#createTransaction` | requirement candidate, title `Create transaction` |
| test `closes a membership with zero balance` | `test-spec\|test/membership.test.js#closes a membership with zero balance` | test-spec candidate, level `unit`, SC-1 from comments, confidence 0.5 |

Totals: 6 candidates (2 api, 3 requirement, 1 test-spec), 5 links, 6 new evidence items, 2 skips. `MEMBER_STATES` and `routes` are constants, not functions, so they give nothing. `writes` has 18 entries: `.spec/project.json` then 6 × (evidence, item) and 5 links.

Spec 014 tasks T001 (fixture extension) adds LINK-0006, `REQ-0003 contradicts code:src/transactions.js#createTransaction`. Once it lands, `createTransaction` is skipped `covered`, `by: ["LINK-0006"]`, and the totals become 5 candidates (2 api, 2 requirement, 1 test-spec), 4 links, 5 new evidence items, 3 skips and 15 writes. LINK-0007 points at the test file, not `#<name>`, so the test-spec candidate stays. Tests that count candidates read the expected numbers from a helper `expectedReverse(dir)` that applies the data model §6 (skip rules) by hand to the fixture's links, or assert per key as below, so they pass before and after 014. Keep both counts and keys in one place: `expectedReverse` lives in `test/helpers/reverse-fixture.js` so `test/brownfield.test.js` and `test/cli-reverse.test.js` share it.

## Phase 1: Parser changes

- [x] T001 Add `endLine` to JS/TS symbols and tests, and `handler: null` and `endLine` to call routes (data model §1, parser changes). Tests in `test/parser-adapter.test.js`:
  - › `symbol endLine` → `export function a() {\n  return 1;\n}` gives symbol `a` with `line` 1, `endLine` 3.
  - › `test endLine` → `test("x", () => {\n  ok();\n});` gives test `x` with `line` 1, `endLine` 3.
  - › `call route keeps id` → `app.post("/a", h)` gives route id `<file>#POST /a`, `handler` null, `endLine` 1. Existing route tests pass unchanged.

- [x] T002 Add Python `endLine` (data model §1). Tests in `test/parser-adapter.test.js`:
  - › `python endLine by indent` → `def a():\n    x = 1\n\n    return x\n\ndef b():\n    pass\n` gives `a` 1–4 and `b` 6–7.
  - › `python method endLine` → class with two methods gives each method its own range.

- [x] T003 Detect route tables (data model §1). Tests in `test/parser-adapter.test.js`:
  - › `route table entry` → `export const routes = [\n  { method: "post", path: "/m/:id", handler: closeIt },\n];` gives one route, id `<file>#POST /m/:id`, `method` `POST`, `handler` `closeIt`, `line` 2.
  - › `table without string path` → `{ method: "GET", path: base + "/x" }` gives no route.
  - › `table with unknown verb` → `{ method: "FETCH", path: "/x" }` gives no route.
  - › `handler not identifier` → `handler: () => 1` gives `handler` null.
  - › `fixture routes file` → fixture `src/routes.js` gives 3 routes on lines 5, 6, 7 with handlers `closeMembership`, `reopenMembership`, `createTransaction`.

- [x] T004 Export `isTestFile` from `src/code-graph.js` unchanged. Check: `npm test` passes; `grep -n "export function isTestFile" src/code-graph.js` finds it.

## Phase 2: Evidence provider

- [x] T005 Create `src/evidence-provider.js` with `CodeEvidenceProvider` and `BabelEvidenceProvider` (data model §2). Tests in `test/evidence-provider.test.js`:
  - › `port throws` → `new CodeEvidenceProvider().scan()` rejects with message `not implemented`.
  - › `fixture facts` → `scan()` on the fixture gives `routes.length` 3, symbols for the four fixture functions with `exported: true`, `isTest: false` and `endLine` set (`closeMembership` 8–11), and one test with `file` `test/membership.test.js`, `line` 5, `endLine` 12.
  - › `exported flag` → a file with `function a(){}`, `export function b(){}`, `export default function c(){}`, `export class K { m(){} }` gives `exported` false, true, true, and `K.m` true.
  - › `python exported` → `def run():` true, `def _hide():` false, method `def go(self):` false.
  - › `paths filter` → `scan({ paths: ["src/routes.js"] })` gives routes only from that file, while `scan.files.length` and `codeGraph` stay the full repo.
  - › `folder prefix` → `paths: ["src"]` includes `src/routes.js` and excludes a file `srcx/a.js`.
  - › `parse failure kept` → a file `src/bad.js` with `export function (` gives a diagnostic for that file, no facts from it, and the other facts unchanged.
  - › `order is stable` → two scans give deep-equal facts.
  - › `does not execute code` → a fixture file containing `throw new Error("ran")` at top level scans without error.

## Phase 3: Mapping (pure)

- [x] T006 Create `src/reverse-engineer.js` helpers (data model §4). Tests in `test/reverse-engineer.test.js`:
  - › `normalize route path` → `/members/:id/close` → `/members/{id}/close`; `/a/` → `/a`; `/` → `/`; `/a/:x/:y` → `/a/{x}/{y}`.
  - › `humanize` → `closeMembership` → `Close membership`; `get_user_by_id` → `Get user by id`; `run2Fast` → `Run2 fast`; a 300-character name → 200 characters.
  - › `test level` → `test/e2e/a.test.js` `e2e`; `test/a.e2e.test.js` `e2e`; `test/integration/a.test.js` `integration`; `test/a.int.test.js` `integration`; `test/a.test.js` `unit`.
  - › `scenario from comments` → the fixture test lines give given `an active member with zero balance`, when `the member is closed`, then `the state is CLOSED`.
  - › `scenario fallback` → lines with no comments and title `t` give given `Not stated in the test`, when `t`, then `The test assertions pass`.
  - › `scenario partial` → only `// Then: ok` gives then `ok` and the other two from the fallback.
  - › `python comments` → `# Given a`, `# When b`, `# Then c` work.

- [x] T007 Add `planCandidates` (data model §4 to §6). Tests in `test/reverse-engineer.test.js`, with hand-built `facts` and `items`:
  - › `route draft` → one route `POST /a/:id` with handler `h` in `src/r.js`, no items → one draft, `item.type` `api`, `item.path` `/a/{id}`, `item.title` `POST /a/{id}`, statement names `h` and `src/r.js`, `link.type` `defined-in`, `link.to` `code:src/r.js`, `evidence.symbol` `POST /a/:id`, confidence 0.5.
  - › `function draft` → exported function `doThing` in `src/a.js` → `item.kind` `functional`, `priority` `medium`, `link.to` `code:src/a.js#doThing`, `link.type` `implemented-in`, confidence 0.4.
  - › `python function confidence` → language `python` → 0.3.
  - › `class not a candidate` → exported class `K` with method `K.m` → one draft for `K.m`, none for `K`.
  - › `test file function skipped` → exported function with `isTest: true` → no draft and no skip entry.
  - › `test draft` → `item.codeRefs` `["code:test/a.test.js"]`, `item.scenarios.length` 1, no link.
  - › `container describe` → a `describe` at 1–10 and an `it` at 2–4 in the same file → one draft for the `it`, one skip `container`.
  - › `long title` → a 250-character test name → `item.title.length` 200, key keeps 250 characters.
  - › `duplicate-in-run` → two routes `GET /x/:id` and `GET /x/:id/` → one draft and one skip `duplicate-in-run`.
  - › `rejected-before beats covered` → a rejected reverse-engineered API `GET /x/{id}` and an approved human API `GET /x/{id}` → skip reason `rejected-before`, `by` the rejected ID.
  - › `exists` → a proposed reverse-engineered requirement linked by a proposed link to `code:src/a.js#doThing` → skip `exists`, `by` the requirement ID.
  - › `covered by link before evidence` → a link to `code:src/a.js#doThing` and an evidence item with `locator.symbol` `doThing` referenced by REQ-0001 → `by` holds only the link ID.
  - › `covered by evidence` → only the evidence case → `by: ["REQ-0001"]`.
  - › `rejected link does not cover` → the only link is `rejected` → draft created.
  - › `method covered by class link` → link to `code:src/a.js#K` covers method `K.m`.
  - › `unsupported name` → a symbol name `a b` → skip `unsupported-name`.
  - › `kinds filter` → `kinds: ["test"]` → only test drafts; route and function facts produce no skips.
  - › `deterministic` → same input twice → deep-equal output.

## Phase 4: Service

- [x] T008 Add `reverse` to `src/spec-service.js` and the `evidenceProvider` option (plan "reverse order"). Tests in `test/brownfield.test.js`:
  - › `AC-06 candidates with evidence` → human `reverse({})` on the fixture → the outcomes in the "Fixture result" table above; every candidate item has `status: "proposed"`, `source: "reverse-engineered"`, `confidence < 0.6`, `createdBy` `{ id: "speccraft", kind: "system" }`, and `evidence[0]` names an item whose `locator` has `path`, `startLine`, `endLine` and whose `contentHash` matches `^sha256:[0-9a-f]{64}$`. Each `expected.json` `reverse.routes` entry appears once as a candidate or skip key. `result.candidates.length >= expected.reverse.minCandidates`.
  - › `evidence lines` → the `reopenMembership` evidence has `locator` `{ path: "src/membership.js", startLine: 13, endLine: 16, symbol: "reopenMembership" }`; the reopen route evidence has `startLine` 6, `endLine` 6, `symbol` `POST /members/:id/reopen`.
  - › `links proposed` → each new link has `status: "proposed"`, `source: "reverse-engineered"`, confidence equal to its item, `evidence` equal to the item's evidence.
  - › `writes order` → `writes[0]` is `.spec/project.json`; `writes.length` equals `expectedReverse(dir).writes`; items validate with `validateItem`.
  - › `audit record` → one new `reverse.run` record, `actor` HUMAN, `target` `"*"`, `summary` `reverse: <c> created, <s> skipped` and `details.created.length` `<c>`, where `<c>` and `<s>` come from `expectedReverse(dir)`.
  - › `second run writes nothing` → run again → `candidates: []`, `writes: []`, `auditRecord: null`, one `exists` skip per first-run candidate plus the first run's `covered` skips (counts from `expectedReverse(dir)`), `snapshotSpec` unchanged.
  - › `rejected stays rejected` → HUMAN rejects the `reopenMembership` requirement (`transition(id, { action: "reject", rationale: "Not a requirement" })`), run again → that key skipped `rejected-before`, `by` that ID.
  - › `dry run` → `reverse({}, { dryRun: true })` → candidate and write counts equal `expectedReverse(dir)`, each candidate has an ID, `auditRecord: null`, `snapshotSpec` unchanged; a real run afterwards gives the same IDs.
  - › `limit by path and kind` → `reverse({ paths: ["src/routes.js"], kinds: ["route"] })` → 2 `api` candidates, no other types, skips only for routes.
  - › `path outside root` → `paths: ["../outside"]` → `PATH_OUTSIDE_ROOT`, snapshot unchanged.
  - › `missing path` → `paths: ["src/none.js"]` → `NOT_FOUND`.
  - › `too many paths` → 101 entries in `paths` → `VALIDATION_FAILED`, path `paths`, nothing written.
  - › `bad kinds` → `kinds: ["class"]` → `VALIDATION_FAILED`, rule `enum`, path `kinds[0]`; `kinds: []` → rule `min`, path `kinds`; `kinds: ["route","route"]` → rule `unique`.
  - › `agent needs propose` → `writeAgents` with `agent-a: ["read"]`, `AGENT_A` → `PERMISSION_DENIED` and the stub provider's `scan` was not called; with `["read","propose"]` → runs, candidates still created by the system actor, audit actor AGENT_A.
  - › `idempotent replay` → same `idempotencyKey` twice → same result, one audit record.
  - › `parse failure continues` → stub provider returning one fact and one diagnostic → one candidate, no error.
  - › `evidence reused` → add a human evidence item first with the same path, lines and hash as the reopen route → the candidate references that ID and `result.evidence` marks it `deduplicated: true`.

- [x] T009 Add the `reverse` CLI command (010 contract line 128, the `reverse [paths…]` row). Tests in `test/cli-reverse.test.js` with `runCli`:
  - › `reverse prints json` → `speccraft reverse --json` exit 0, JSON `result.candidates.length` equals `expectedReverse(dir).candidates`.
  - › `no store exits 6` → run in an empty temp directory → exit 6, `error.code` `STORE_NOT_INITIALIZED`.
  - › `reverse with kinds` → `speccraft reverse src/routes.js --kinds route --json` → 2 candidates.
  - › `bad kind exits 2` → `--kinds class` → exit 2 (usage), stderr names `kinds[0]`.
  - › `dry run` → `--dry-run` → no new files under `.spec/items/`.

## Phase 5: Wiring and close

- [ ] T010 If spec 011 is built, make `POST /api/reverse` pass `{ paths, kinds }` (011 HTTP contract, the `/api/reverse` row). Check: `npm test` for `test/http-*.test.js` passes. *Not done 2026-12-16: 011 is not built; `src/platform-http.js` has no `/api/reverse`.*
- [ ] T011 Time `reverse({})` on the spec 019 1k generated fixture when it exists. Check: under 10 seconds (SC-004). If 019 is not built yet, record this in [checklists/requirements.md](checklists/requirements.md) as still open. *Open 2026-12-16: the 019 fixture does not exist yet.*
- [x] T012 Run `npm test`; all tests pass. Run `git diff --check`.
- [x] T013 Tick [checklists/requirements.md](checklists/requirements.md) and set this spec's status to "Implemented, <date>".
