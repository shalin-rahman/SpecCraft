# Tasks: Brownfield candidates with evidence

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)
**Status**: T001–T013 done 2026-12-16 except T011 (waits for 019); T010 done 2026-12-18 after spec 011. Amendment A1 tasks T014–T020 done 2026-12-16.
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

- [x] T010 If spec 011 is built, make `POST /api/reverse` pass `{ paths, kinds }` (011 HTTP contract, the `/api/reverse` row). Check: `npm test` for `test/http-*.test.js` passes. *Not done 2026-12-16: 011 is not built; `src/platform-http.js` has no `/api/reverse`.* **Deferred to spec 011 (D-34).** *Done 2026-12-18: spec 011 built the route in `src/http-routes.js`; test `POST /api/reverse passes paths and kinds to the service` in `test/http-server.test.js`.*
- [ ] T011 Time `reverse({})` on the spec 019 1k generated fixture when it exists. Check: under 10 seconds (SC-004). If 019 is not built yet, record this in [checklists/requirements.md](checklists/requirements.md) as still open. *Open 2026-12-16: the 019 fixture now exists (019 T012). On a Windows 10 dev machine the 1k first run took 62.4 s (dry run 35.3 s, second run 3.8 s, 3,175 candidates). Not yet run on the CI runner.* **Deferred to spec 019 (D-34).**
  - Measured 2026-12-18 (Windows, i7-6820HQ, Node 26.15.0, fresh 1k fixture from `benchmarks/generate-fixture.js`): 18,266 ms and 18,943 ms, 3,175 candidates, 104 skipped. **Fails SC-004 (under 10 s).** A dry run that writes nothing took 12,486 ms, so analysis alone is over the limit and the roughly 6,300 candidate and evidence files add about 6 s. A rough CPU profile (it also covered fixture generation) was mostly idle time waiting on file I/O, plus about 2 s in `redactSecrets`. Left open; the speed-up needs its own spec, as spec 021 did for sync. That is [spec 028](../028-reverse-rank-cap/spec.md) (D-48), drafted 2026-12-18.
- [x] T012 Run `npm test`; all tests pass. Run `git diff --check`.
- [x] T013 Tick [checklists/requirements.md](checklists/requirements.md) and set this spec's status to "Implemented, <date>".

## Phase 6: Amendment A1 (guard rules, rejections that end when code changes)

The owner confirmed plan decisions 14–17 as written on 2026-12-16. If the owner later changes one, change the named test first.

### Fixture result with A1, worked out by hand

Guards in the fixture (data model §4.5 table): `requestClosure` line 4, `closeMembership` line 9, `reopenMembership` line 14 (`src/membership.js`); `createTransaction` lines 4 and 5 (`src/transactions.js`). The `closeMembership` guard is `covered`, `by: ["RULE-0001"]` through LINK-0004 (REQ-0001 `implemented-in` `closeMembership`) and LINK-0001 (REQ-0001 `governed-by` RULE-0001). The other four become `rule` candidates, each with one evidence item (the `if` line) and one `implemented-in` link. Rule IDs come after all other candidates, so the first six candidates keep their IDs.

A full run: 10 candidates (2 api, 3 requirement, 1 test-spec, 4 rule), 9 links, 10 new evidence items, 3 skips, 30 writes (`project.json`, 10 × (evidence, item), 9 links). After spec 014's LINK-0006 lands: 9 candidates, 8 links, 9 evidence items, 4 skips, 27 writes. LINK-0006 names a requirement, not a rule, so no guard outcome changes. `expectedReverse` must give both.

- [x] T014 Record guards in `src/parser-adapter.js` (data model §1.1); add `guards: []` to the common parse result so Python and failed parses return an empty list. Tests in `test/parser-adapter.test.js`:
  - › `guard single statement` → `export function f(x) {\n  if (x < 0) throw new RangeError("neg");\n}` → one guard: `id` `<file>#f@2`, `symbol` `f`, `line` 2, `endLine` 2, `condition` `x < 0`, `errorName` `RangeError`, `message` `neg`.
  - › `guard block` → `if (!ok) {\n    throw new Error(\`no\`);\n  }` inside `function g` → `line` 2, `endLine` 4, `message` `no`.
  - › `not guards` → an `if … throw … else …`; a block holding `log(); throw e;`; `if (a) return;` → no guards.
  - › `method guard` → `class K { m(v) { if (!v) throw new Error("x"); } }` → `symbol` `K.m`.
  - › `module level guard` → top-level `if (x) throw new Error("y");` → no guard.
  - › `error shapes` → `throw err` → `errorName` null, `message` null; `throw Error("a")` → `errorName` `Error`, `message` `a`; ``throw new Error(`a ${b}`)`` → `message` null.
  - › `fixture guards` → fixture `src/membership.js` gives guards on lines 4, 9, 14 with symbols `requestClosure`, `closeMembership`, `reopenMembership`; `src/transactions.js` gives lines 4 and 5 with conditions `!ALLOWED_STATES.includes(member.state)` and `amount <= 0`.
  - › `python has no guards` → a `.py` file with `if x: raise ValueError()` → `guards` deep-equals `[]`.
  - Existing parser tests pass unchanged.

- [x] T015 Add `lineRangeHash` to `src/evidence-provider.js`, make `locateLines` in `src/spec-service.js` use it, and add `guards` and `contentHash` to `CodeFacts` (data model §2). Tests in `test/evidence-provider.test.js`:
  - › `hash matches captureEvidence` → on a fixture copy, the `reopenMembership` symbol's `contentHash` equals the `contentHash` of the item HUMAN `addEvidence({ kind: "code", locator: { path: "src/membership.js", startLine: 13, endLine: 16 } })` stores (the path `captureEvidence` uses).
  - › `hash ignores CRLF and trailing newline` → `lineRangeHash("a\r\nb\r\n", 1, 2)` equals `lineRangeHash("a\nb", 1, 2)`.
  - › `guard facts` → fixture scan gives 5 guards, all `exported: true`, `isTest: false`, each with `contentHash` matching `^sha256:[0-9a-f]{64}$`.
  - › `guard exported flag` → a guard in a non-exported `function h` has `exported: false`; a guard in `test/a.test.js` has `isTest: true`.
  - › `paths filter guards` → `scan({ paths: ["src/transactions.js"] })` gives only the two `createTransaction` guards.
  - Existing evidence tests in `test/brownfield.test.js` ("evidence lines", "evidence reused") pass unchanged.

- [x] T016 Add the `guard` kind and guard → `rule` drafts to `src/reverse-engineer.js` (data model §4.5, §5, §6 guard column); export `guardText`. Tests in `test/reverse-engineer.test.js`, with hand-built facts and items:
  - › `guard text` → `guardText("a  &&\n   b")` is `a && b`; `guardText('key !== "AKIAABCDEFGHIJKLMNOP"')` holds `[REDACTED]` and not `AKIA`.
  - › `rule draft` → exported guard in `src/a.js`, symbol `doThing`, condition `x < 0`, `errorName` `RangeError`, `message` `neg` → `item.type` `rule`, `ruleKind` `validation`, `title` `neg`, `condition` `x < 0`, `consequence` `doThing throws RangeError: neg`, `exceptions` `[]`, confidence 0.3, `link` `{ to: "code:src/a.js#doThing", type: "implemented-in" }`, `evidence` `{ kind: "code", path: "src/a.js", startLine, endLine, symbol: "doThing" }`, key `rule|src/a.js#doThing if x < 0`.
  - › `title and consequence fallbacks` → `message` null → title `Guard in Do thing`, consequence `doThing throws RangeError`; `errorName` null and `message` `m` → `doThing throws an error: m`; both null → `doThing throws an error`.
  - › `secret in condition` → condition `token == "AKIAABCDEFGHIJKLMNOP"` → `condition`, `statement`, `key` hold `[REDACTED]`; no draft field contains `AKIA`.
  - › `non-exported or test guard` → no draft and no skip.
  - › `duplicate condition` → two guards in `doThing` with conditions `x < 0` and `x  <\n 0` (same after `guardText`) → one draft, one skip `duplicate-in-run`.
  - › `exists rule` → a proposed reverse-engineered rule with condition `x < 0` that is `from` of a proposed link to `code:src/a.js#doThing` → skip `exists`, `by` that rule.
  - › `covered by direct link` → a human approved rule linked (`from` or `to`) to `code:src/a.js#doThing` → skip `covered`, `by` that rule ID.
  - › `covered through requirement` → REQ `implemented-in` `code:src/a.js#doThing` and REQ `governed-by` RULE (both approved, human) → `covered`, `by: [RULE id]`; with `constrained-by` instead → same; with the RULE link `rejected` → draft created.
  - › `other reverse rule does not cover` → a reverse-engineered rule for condition `y` linked to `doThing` → the guard with condition `x < 0` still drafts.
  - › `unsupported symbol` → symbol `a b` → skip `unsupported-name`.
  - › `guard order` → facts of all four kinds, default `kinds` → rule drafts come after every test-spec draft.
  - › `kinds guard only` → `kinds: ["guard"]` → only rule drafts; no skips for other kinds.

- [x] T017 Apply data model §6.1 to `rejected-before` for all four kinds in `src/reverse-engineer.js`; return `rejectedBefore` on drafts. Tests in `test/reverse-engineer.test.js`:
  - › `rejected unchanged blocks` → a rejected reverse-engineered requirement linked to `code:src/a.js#doThing`, whose evidence item has `kind: "code"`, `locator.path` `src/a.js` and `contentHash` equal to the fact's → skip `rejected-before`, `by` that ID.
  - › `rejected changed comes back` → same, hash differs → one draft with `rejectedBefore: [that ID]`, no skip.
  - › `rejected moved file` → evidence `locator.path` `src/old.js`, same hash → draft with `rejectedBefore`.
  - › `rejected without code evidence holds` → the rejected item lists no evidence, or only a `human-note` → skip `rejected-before`.
  - › `only blocking items in by` → two rejected items, one unchanged and one changed → skip `rejected-before`, `by` only the unchanged one.
  - › `exists after change` → a changed rejected item plus a proposed reverse-engineered one for the same key → skip `exists`, not a draft.
  - › `each kind` → one changed-rejected case each for route (API by method and path), test (test-spec by title and file) and guard (rule by condition and link) → a draft with `rejectedBefore`.
  - › `rejected-before beats covered` (existing, T007) passes unchanged: the rejected API has no evidence, so it still blocks.

- [x] T018 Service, fixture helper and CLI. In `src/spec-service.js` copy `rejectedBefore` into result candidates (`[]` when none). In `src/cli-format.js` append `  (replaces <IDs>)` to a candidate row when `rejectedBefore` is not empty. In `test/helpers/reverse-fixture.js` add the five guards to `FIXTURE_FACTS` and apply the guard `covered` rule (data model §6, rule 4 (a) and (b)) by hand, so totals match "Fixture result with A1" before and after spec 014. Tests:
  - `test/brownfield.test.js`:
    - › `AC-06 candidates with evidence` (existing) → passes with the new `expectedReverse` totals; every candidate result entry has `rejectedBefore: []`.
    - › `guard candidates` → User Story 4 scenarios 1–3: the `requestClosure` rule has the title, condition, consequence and link in the spec; its evidence `locator` is `{ path: "src/membership.js", startLine: 4, endLine: 4, symbol: "requestClosure" }`; the `closeMembership` guard is skipped `covered`, `by: ["RULE-0001"]`; `createTransaction` gives two rule candidates.
    - › `guard secret never stored` → add `src/keys.js` with `export function check(k) {\n  if (k !== "AKIAABCDEFGHIJKLMNOP") throw new Error("bad key");\n}`, run `reverse({ kinds: ["guard"] })` → the rule's `condition` holds `[REDACTED]`; no file under `.spec/` contains `AKIA`.
    - › `rejected comes back after edit` → User Story 2 scenarios 3 and 4: HUMAN rejects the `reopenMembership` requirement; change line 15 of `src/membership.js` (`state: "ACTIVE"` → `state: "REOPENED"`); run → a new requirement candidate for that key with `rejectedBefore: [rejected ID]`; the rejected item file is byte-for-byte unchanged; run again → skip `exists`.
    - › `rejection survives a move` → User Story 2 scenario 5: reject as above, insert two blank lines at the top of `src/membership.js`, run → skip `rejected-before`.
    - › `rejected stays rejected` (existing) passes unchanged.
    - › `kinds guard only` → `reverse({ kinds: ["guard"] })` → 4 `rule` candidates, 1 `covered` skip.
    - › `bad kinds` (existing) → the `enum` message lists `guard`.
  - `test/cli-reverse.test.js`:
    - › `reverse guard kind` → `speccraft reverse --kinds guard --json` → 4 candidates.
    - › `replaces shown` → after the reject-and-edit steps above, `speccraft reverse` (text output) prints a row that ends with `(replaces <rejected ID>)`.

- [x] T019 Update contracts and docs: the 010 CLI row `--kinds route,function,test,guard` ([cli-commands.md](../010-cli/contracts/cli-commands.md) line 132); the 011 HTTP `/api/reverse` row says `kinds` takes the same four values and `ReverseResult` candidates carry `rejectedBefore` ([http-routes.md](../011-mcp-http-adapters/contracts/http-routes.md) line 65); [workspace-setup.md](../../docs/workspace-setup.md) line 56 and the 013 row of [product-scope.md](../../docs/product-scope.md) mention `rule` candidates from guards and that a rejection ends when the code behind it changes. Check: `grep -rn "route,function,test" specs docs` finds only the new four-kind form.

- [x] T020 Run `npm test`; all tests pass. Run `git diff --check`. Tick the A1 lines in [checklists/requirements.md](checklists/requirements.md) and set the spec status to "Implemented, <date>, with amendment A1".
