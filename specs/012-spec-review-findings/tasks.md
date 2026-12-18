# Tasks: Spec review engine and findings

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)
**Status**: Implemented, 2026-12-16
**Prerequisite**: spec 008, 009 and 010 tasks done (store, service, `test/helpers/spec-fixture.js` with `copyFixture`, `FIXED_CLOCK`, `writeAgents`; CLI command table).

Service tests use `createSpecService({ root: copyFixture(), clock: FIXED_CLOCK, actor })`. `HUMAN` is `{ kind: "human", id: "dev@example.com" }`. Agent actors are set up with `writeAgents` as in spec 009 tests.

## Analysis notes (2026-12-16, before implementation)

- T001, T002 and T012 code was already in place from specs 008 and 009 (`DOC_REF_PATTERN` and finding targets, `ctx.captureEvidence`, the finding guards). Only their tests are added here.
- `recordFindings` needs `ctx.actor` and `ctx.store`; the service context gains both. It returns file entries and the new index; the caller writes them, so spec 014 can reuse it inside its own mutation.
- `runDetectors` and `scoreTargets` also take `links` (stale-reference and traceability read approved links).
- `captureEvidence` deduplicates only against stored evidence, so `reviewSpec` keeps one evidence record per section per run.
- Pair limit (data model §2.4): the 500 counts candidate pairs that share an index word and that some pair detector applies to (by type and scope).
- `createProviderRouter().complete` threw a plain `Error`; it now also carries `failures` so `PROVIDER_UNAVAILABLE` can report them. The message is unchanged.
- T013 `prompt is redacted`: `redactSecrets` (spec 009) does not match `api_key=sk-…`, and 009 keeps `SECRET_LITERAL_PATTERN` unchanged. The test uses `token = "sk-abc123def456ghi789"`, which the pattern covers. Widening the pattern is a separate change.
- T015: spec 011 is not built, so 011 wires the MCP and HTTP routes.

## Phase 1: Schema and shared helpers

- [x] T001 Add `DOC_REF_PATTERN` to `src/spec-schema.js` and allow it in finding `targets` (data model §1). Check `category` against the §3 list in the service, not the schema. Tests in `test/spec-schema.test.js`:
  - › `finding accepts doc target` → a finding with `targets: ["doc:docs/requirements.md#REQ-130"]` passes `validateItem`.
  - › `finding rejects bad target` → `targets: ["docs/requirements.md"]` throws `VALIDATION_FAILED`, path `targets[0]`.

- [x] T002 If `src/spec-service.js` has no `ctx.captureEvidence`, extract it from `addEvidence` steps 1–7 (009 contract §8) and make `addEvidence` call it. Tests in `test/spec-service.test.js`:
  - › `addEvidence still dedupes` → the existing 009 evidence tests pass unchanged.

- [x] T003 [P] Create `src/findings.js` with `normalizeMessage`, `findingFingerprint` (data model §4.1). Tests in `test/findings.test.js`:
  - › `normalize collapses case, space, digits` → `normalizeMessage("  Took 30  Days ")` is `"took # days"`.
  - › `fingerprint ignores target order` → targets `["B","A"]` and `["A","B"]` give the same value.
  - › `fingerprint prefers key over message` → same detector, targets and key with different messages give the same value.
  - › `fingerprint format` → matches `^sha256:[0-9a-f]{64}$`.

## Phase 2: Engine (pure)

- [x] T004 Create `src/review-engine.js` with `parseRequirementDoc`, `stem`, `contentWords` (data model §1, §2.4). Tests in `test/review-engine.test.js`:
  - › `parses fixture sections` → fixture `docs/requirements.md` gives 4 sections, IDs `REQ-104, REQ-121, REQ-130, REQ-140`, `REQ-104.startLine` 3, `endLine` 4, target `doc:docs/requirements.md#REQ-104`.
  - › `skips headings in code fences` → a fenced `## REQ-9 X` is not a section.
  - › `deeper heading stays in body` → `## REQ-1 A` then `### Acceptance criteria` then `- Given x` → 1 section, `hasAcceptanceCriteria` true.
  - › `no sections gives diagnostic` → `"# Notes\ntext"` → `sections: []`, diagnostic `no-requirements-found`.
  - › `duplicate section id` → second `## REQ-1` gives diagnostic `duplicate-section-id`.
  - › `stem examples` → `stem("closure")` `"clos"`, `stem("closed")` `"clos"`, `stem("members")` `"member"`, `stem("is")` `"is"`.
  - › `contentWords drops stopwords and digits` → `contentWords("A closed member may create transactions for 30 days")` equals `["clos","creat","member","transaction"]` in any order.

- [x] T005 Add detectors §2.1–§2.5 and `runDetectors`. Tests in `test/review-engine.test.js`:
  - › `AC-05 fixture drafts` → `runDetectors({ sections: <fixture>, items: [], allItems: [] })` gives exactly: `review.vague-term` on REQ-130 twice (keys `fast`, `quickly`); `review.missing-actor` on REQ-140 only; `review.missing-acceptance-criteria` on all four; one `review.contradiction` with targets REQ-104 and REQ-121 (doc refs, sorted). Every draft has `category`, `severity`, `targets.length >= 1`, non-empty `suggestedFix`.
  - › `authorized is not vague` → `"An authorized officer approves."` gives no vague-term draft.
  - › `cannot is not permissive` → restrictive `"A member cannot close an account"` vs `"A member cannot reopen an account"` gives no contradiction.
  - › `stored requirement with actors field skips missing-actor` → requirement with `actors: ["ACT-0001"]` and statement without role words → no draft.
  - › `duplicate at 0.8` → two requirements with statements `"member closes account after approval"` and `"member closes account after approval today"` → one `review.duplicate`; two-word statements → none.
  - › `pair limit` → 40 restrictive and 40 permissive items sharing 2 words → 500 pair drafts at most and diagnostic `pair-limit-reached`.

- [x] T006 Add the §2.6 stored-item detectors. Tests in `test/review-engine.test.js`, one per row:
  - › `rule conflict` → two rules, condition `"Balance = 0"` and `"balance  = 0"`, consequences differ → one draft, severity high.
  - › `ambiguous transition` → two transitions `A` `"go"` to `B` and `C`, no guards → one draft, key `A|go`; add a guard to one → none.
  - › `unreachable and dead end` → states A (initial), B, C, D terminal; A→D; B→D → unreachable B and C; dead end C.
  - › `fixture workflow is clean` → fixture `WF-0001` gives no workflow drafts.
  - › `missing error case` → requirement with one criterion `then: "closure recorded"` → one low draft; add criterion `then: "request rejected"` → none.
  - › `api checks` → fixture `API-0001` gives none; remove the 409 response → `review.api-missing-error-response`; set `authorization: ""` → `review.api-missing-authorization`.
  - › `entity and actor checks` → entity with `identifiers: []` and role actor with `permissions: []` → one draft each.
  - › `stale reference` → requirement with `evidence: ["EVD-9999"]` → medium, key `EVD-9999`; approved link to a deprecated item → low.
  - › `rejected items are skipped` → a rejected requirement with no criteria gives no draft.

- [x] T007 Add `scoreTargets` (data model §5.2). Tests in `test/review-engine.test.js`:
  - › `scores from weights` → target with one medium ambiguity and one high contradiction → `clarity 0.75, completeness 1, consistency 0.5`.
  - › `floor at zero` → five high incompleteness → `completeness 0`.
  - › `traceability` → stored item with evidence and no approved link → `0.5`; doc target → `null`.

## Phase 3: Finding writer

- [x] T008 Add `recordFindings` and `loadFindingsIndex` (data model §4.2–§4.4). Tests in `test/findings.test.js` (using a real service ctx on `copyFixture()`):
  - › `creates with stored shape` → one draft → item `FIND-0001` with `status: proposed`, `source: inferred`, `confidence: 0.6`, `state: open`, `fingerprint` from §4.1, title `<category>: …`; `validateItem` passes.
  - › `second run unchanged` → same draft again → `unchanged: 1`, no file write.
  - › `changed severity updates` → same fingerprint, severity `high` → `updated: 1`, `version: 2`.
  - › `fixed reopens` → resolve as `fixed`, run again → `reopened: 1`, `resolution: null`, history has `reopen`.
  - › `accepted-risk suppressed` → resolve as `accepted-risk`, run again → `suppressed: 1`, still resolved.
  - › `auto-resolve in scope only` → finding on REQ-0001, run with no drafts and `scope.targets: ["REQ-0002"]` → not resolved; `scope.targets: null` → `autoResolved: 1`, `updatedBy.kind: "system"`.
  - › `auto-resolve needs detector in scope` → `scope.detectors: ["review.duplicate"]` does not close a `review.vague-term` finding.
  - › `index rebuilt` → delete `.spec/.cache/findings-index.json`, run again → `unchanged`, no duplicate created.

## Phase 4: Service

- [x] T009 Add `reviewSpec` (plan "reviewSpec order"). Tests in `test/review-service.test.js`:
  - › `AC-05 review of requirements doc` → human run with `paths: ["docs/requirements.md"]` → `result.findings` contains the four AC-05 kinds; each has category, severity, targets, at least one evidence ID whose item has `kind: "doc"`, non-empty `suggestedFix`; `counts.created` 8; one `review.run` audit record with `details.created.length` 8.
  - › `doc evidence points at section` → the REQ-130 vague-term evidence has `locator.path` `docs/requirements.md`, `startLine` 9.
  - › `second run writes nothing` → `counts.unchanged` 8, `writes: []`, `auditRecord: null`.
  - › `fixing REQ-140 auto-resolves` → replace REQ-140 body with `"The system sends each member a statement every month.\nGiven a member, When the month ends, Then a statement is sent."` → `counts.autoResolved` 2.
  - › `dry run writes nothing` → `{ dryRun: true }` → findings with IDs `FIND-0001…`, `auditRecord: null`, no new files under `.spec/items/finding/`.
  - › `stored items review` → `reviewSpec({})` → a `scores` entry for each non-rejected, non-deprecated item of a reviewed type; all values in 0–1 or null.
  - › `ids scope` → `ids: ["REQ-0001"]` → `scope.itemCount` 1; `ids: ["REQ-9999"]` → `NOT_FOUND`.
  - › `path errors` → `"../x.md"` `PATH_OUTSIDE_ROOT`; `"docs/none.md"` `NOT_FOUND`; file over `maxFileBytes` `PAYLOAD_TOO_LARGE`.
  - › `agent needs propose` → agent with only `read` → `PERMISSION_DENIED`; with `propose` → runs; doc evidence `status: proposed`.
  - › `idempotent replay` → same `idempotencyKey` twice → same result, one audit record.
  - › `no network without llm` → `fetchImpl` that throws if called; run without `llm` → not called.

- [x] T010 Add `listFindings` (data model §7). Tests in `test/review-service.test.js`:
  - › `default lists open` → after the AC-05 run → 8 findings sorted by ID; `counts.medium` 7, `counts.high` 1.
  - › `severity at or above` → `severity: "high"` → 1 finding; `counts` covers filtered set.
  - › `target filter` → `target: "doc:docs/requirements.md#REQ-140"` → 2 findings.
  - › `paging` → `limit: 3` → 3 findings and `nextCursor` `FIND-0003`; next page starts at `FIND-0004`.
  - › `bad filter` → `state: "closed"` → `VALIDATION_FAILED`, path `state`; `limit: 0` → path `limit`.

- [x] T011 Add `resolveFinding` (data model §6). Tests in `test/review-service.test.js`, one per check row in order:
  - › `id must be FIND` → `"REQ-0001"` → `VALIDATION_FAILED`, path `id`.
  - › `missing finding` → `"FIND-9999"` → `NOT_FOUND`.
  - › `bad resolution` → `"wont-fix"` → `VALIDATION_FAILED`, path `resolution`.
  - › `agent fixed refused` → agents with or without `review` → `HUMAN_APPROVAL_REQUIRED`; a human → resolved. *Changed 2026-12-18 for D-38; was `agent fixed needs review`.*
  - › `agent accepted-risk refused` → `HUMAN_APPROVAL_REQUIRED`.
  - › `already resolved` → `INVALID_TRANSITION`, details `{ id, state: "resolved", action: "resolve" }`.
  - › `blank rationale` → `"  "` → `RATIONALE_REQUIRED`.
  - › `human resolves` → `state: resolved`, `version` +1, audit `finding.resolve` with `details.resolution`, last history entry `{ actor, action: "resolve" }`.
  - › `no store` → `resolveFinding`, `listFindings` and `reviewSpec` in a directory without `.spec/` → `STORE_NOT_INITIALIZED`, nothing written.

- [x] T012 Add the finding guard to `createItem`, `updateItem`, `transition` (plan decision 15). Tests in `test/spec-service.test.js`:
  - › `createItem refuses finding` → `VALIDATION_FAILED`, message `findings are created by review and sync`.
  - › `updateItem refuses FIND` and › `transition refuses FIND` → `VALIDATION_FAILED`.

- [x] T013 Add the LLM pass (data model §8) and the `fetchImpl` service option. Tests in `test/review-service.test.js`:
  - › `llm findings are capped` → settings `llm` with one `ollama` provider, `fetchImpl` returning `{ message: { content: '[{"category":"ambiguity","severity":"high","message":"m","suggestedFix":"f"}]' } }` → one finding, detector `llm.ambiguity`, severity `medium`, `source: inferred`, `confidence` 0.6, one `llm` evidence; `result.llm.providerId` set.
  - › `prompt is redacted` → item statement with `token = "sk-abc123def456ghi789"` → request body sent to `fetchImpl` does not contain `sk-abc123`.
  - › `no provider config` → `PROVIDER_UNAVAILABLE`, nothing written.
  - › `all providers fail` → `fetchImpl` rejects → `PROVIDER_UNAVAILABLE`, nothing written.
  - › `bad llm output` → content `"not json"` → no LLM finding, diagnostic `llm-invalid-output`; deterministic findings still recorded.

## Phase 5: Wiring and close

- [x] T014 Wire the CLI rows `review`, `validate`, `findings`, `findings resolve` (spec 010 contract lines 124–127, 182, 184) to the new service methods. Tests in `test/cli-review.test.js`:
  - › `review exits 10 on high` → `speccraft review docs/requirements.md` exit 10 (contradiction is high).
  - › `fail-on none exits 0` → `--fail-on none` → exit 0.
  - › `validate writes nothing` → `speccraft validate` → no new files in `.spec/items/finding/`.
  - › `findings resolve` → `speccraft findings resolve FIND-0001 --resolution false-positive --rationale "Test"` → exit 0, JSON `item.state` `resolved`.

- [x] T015 (2026-12-16: spec 011 is not built, so nothing was wired here; 011 wires them.) If spec 011 is built, wire the `spec-review-run` and `spec-findings-list` tools, `POST /api/review`, `GET /api/findings` and `POST /api/findings/:id/resolve` to these methods; otherwise 011 wires them (mcp-tools.md §4.18 and §4.9, http-routes.md §2.4). There is no MCP resolve tool. Check: `npm test` for `test/mcp-*.test.js` and `test/http-*.test.js` passes.
- [x] T016 Run `npm test`; all tests pass. Run `git diff --check`.
- [x] T017 Tick [checklists/requirements.md](checklists/requirements.md) and set this spec's status to "Implemented, <date>".
