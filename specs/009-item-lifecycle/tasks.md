# Tasks: Item lifecycle and service layer

**Input**: [spec.md](spec.md), [plan.md](plan.md), [contracts/service.md](contracts/service.md)
**Status**: Implemented, 2026-12-16
**Prerequisite**: spec 008 tasks T001–T008 done (store, schema, errors, fixture).

Test setup for every service test is in plan.md "Test Plan": temp copy of the fixture, fixed clock, actors `HUMAN`, `AGENT_A`, `AGENT_B`, and a `snapshotSpec(dir)` helper that returns a map of `relative path -> sha256` for every file under `.spec/` except `.cache/`. Put `snapshotSpec`, `copyFixture` and the actors in `test/helpers/spec-fixture.js` (no tests in that file).

## Phase 1: Shared helpers

- [x] T001 Create `test/helpers/spec-fixture.js` with `copyFixture()` (returns `{ dir, cleanup }`), `snapshotSpec(dir)`, `FIXED_CLOCK`, `HUMAN`, `AGENT_A`, `AGENT_B`, and `writeAgents(dir, config)`.
  - Check: used by T003–T012; no `test(...)` calls in the file.

- [x] T002 [P] Create `src/redaction.js` (plan "Module contracts"). Change `src/security-review.js` to `import { SECRET_LITERAL_PATTERN } from "./redaction.js"` and use it where the local literal was. No other change in that file.
  Tests in `test/redaction.test.js`:
  - "redacts AWS key": `redactSecrets("id AKIAABCDEFGHIJKLMNOP end", { env: {} })` equals `"id [REDACTED] end"`.
  - "redacts every match": a string with two GitHub tokens (`ghp_` + 24 letters) has two `[REDACTED]` and no `ghp_`.
  - "redacts private key header": `"-----BEGIN RSA PRIVATE KEY-----"` becomes `"[REDACTED]"`.
  - "redacts env secret values": `redactSecrets("pw is hunter2hunter2", { env: { DB_PASSWORD: "hunter2hunter2" } })` equals `"pw is [REDACTED]"`.
  - "ignores short env values": env `{ API_KEY: "abc" }` leaves `"abc"` in place.
  - "ignores non-secret env names": env `{ HOME: "/home/someone" }` leaves the path in place.
  - "non-string passes through": `redactSecrets(null)` is `null`.
  - "pattern unchanged": `SECRET_LITERAL_PATTERN.flags` is `"i"`.
  - Check: existing tests that cover `security-review.js` pass unchanged.

- [x] T003 [P] Create `src/path-guard.js` (plan "Module contracts").
  Tests in `test/path-guard.test.js` (temp dir with `a/b.txt`):
  - "resolves inside root": `resolveInsideRoot(dir, "a/b.txt")` returns `relative: "a/b.txt"` and an absolute path under `dir`.
  - "rejects parent escape": `"../x"` rejects with `PATH_OUTSIDE_ROOT`, `details.path: "../x"`.
  - "rejects absolute outside": `resolve(dir, "..", "x")` rejects with `PATH_OUTSIDE_ROOT`.
  - "rejects symlink escape": a symlink `a/link -> <other temp dir>`; `"a/link/f.txt"` rejects with `PATH_OUTSIDE_ROOT`. Skip with `t.skip("symlink not permitted")` when `symlink` throws `EPERM` (Windows without developer mode).
  - "mustExist": `resolveInsideRoot(dir, "a/missing.txt", { mustExist: true })` rejects with `NOT_FOUND`; without `mustExist` it resolves.
  - "rejects NUL": `"a\0b"` rejects with `VALIDATION_FAILED`.
  - "root itself is allowed": `"."` returns `relative: ""`.

- [x] T004 [P] Create `src/agent-permissions.js` (plan "Module contracts").
  Tests in `test/agent-permissions.test.js`:
  - "missing file gives defaults": `loadAgents(tmp)` with no file returns `{ actors: [], defaultAgentPermissions: ["read", "propose"] }`.
  - "humans and system pass": `can(HUMAN, "review", cfg)` and `can({ id: "speccraft", kind: "system" }, "review", cfg)` are `true`.
  - "listed agent uses its list": cfg with actor `agent:agent-b` holding `permissions: ["read", "review"]`; `can(AGENT_B, "propose", cfg)` is `false`, `"review"` is `true`.
  - "unlisted agent uses default": `can(AGENT_A, "review", cfg)` is `false`, `"read"` is `true`.
  - "empty permissions": agent with `[]` fails `read`.
  - "invalid file is corrupt": `agents.json` containing `{"actors":[{"id":"agent:x","kind":"agent","createdAt":"2026-11-27T10:00:00.000Z","permissions":["approve"]}]}` makes `loadAgents` reject with `STORE_CORRUPT`, `details.path: ".spec/agents.json"`.
  - "actorKey": `actorKey(AGENT_B)` is `"agent:agent-b"`.
  - "requirePermission throws": `requirePermission(AGENT_A, "review", cfg)` throws `PERMISSION_DENIED` with `details: { actor: "agent-a", permission: "review" }`.

## Phase 2: Lifecycle (pure)

- [x] T005 Create `src/lifecycle.js` (plan "Module contracts").
  Tests in `test/lifecycle.test.js`, group "lifecycle rules":
  - "allowed moves": for each of the 5 actions, `canTransition(from, action)` is `true` for its `from` and `false` for the other 4 statuses (table-driven, 25 cases).
  - "initial status": human + `human` → `draft`; human + `imported` → `proposed`; agent + `inferred` → `proposed`; system + `reverse-engineered` → `proposed`.
  - "applyTransition is pure": the input object is deep-equal to a copy taken before the call.
  - "approve adds review and history": approving a `proposed` item returns `status: "approved"`, one new review `{ verdict: "approve", comment: <rationale>, advisory: false }`, and a history entry `{ action: "approve", version: item.version + 1 }`.
  - "agent cannot approve": `applyTransition(item, { action: "approve", actor: AGENT_A, rationale: "x" })` throws `HUMAN_APPROVAL_REQUIRED`.
  - "human-only before status": an agent `deprecate` on a `draft` item throws `HUMAN_APPROVAL_REQUIRED`, not `INVALID_TRANSITION`.
  - "blank rationale": `rationale: "   "` throws `RATIONALE_REQUIRED`.
  - "bad move": `approve` on `draft` throws `INVALID_TRANSITION` with `details: { id, status: "draft", action: "approve" }`.
  - "graph mapping": `toGraphReviewState` gives `candidate`, `proposed`, `approved`, `deprecated`, `rejected`; `("approved", { verification: "stale" })` gives `stale`; `("bogus")` throws `TypeError`.

## Phase 3: Service core

- [x] T006 Create `src/spec-service.js` with `createSpecService`, the `mutate` runner, `getProject`, `getItem`, `listItems`, `search`, `getLink`, `listLinks`, `readAudit`, and `createItem`. Follow contract §1–§4.
  Tests in `test/spec-service.test.js`:
  - "bad actor": `createSpecService({ root, actor: { id: "", kind: "human" } })` throws `VALIDATION_FAILED`, `details.path: "actor"`.
  - "getProject counts": fixture gives `counts.byType.requirement === 3` and `counts.byStatus.approved === 9`.
  - "getItem with links": `getItem("REQ-0001")` returns 4 outgoing links and 0 incoming.
  - "getLink reads one link": `getLink("LINK-0001")` returns the fixture link; `getLink("LINK-0099")` rejects with `NOT_FOUND`; `getLink("REQ-0001")` rejects with `VALIDATION_FAILED`, `details.path: "id"`.
  - "getItem bad id": `getItem("../x")` rejects with `VALIDATION_FAILED`, `details.path: "id"`.
  - "listItems empty page": `listItems({ type: "decision" })` (the fixture has no decisions; `glossary` is not an item type) returns `{ items: [], nextCursor: null }`.
  - "getItem type mismatch": `getItem("REQ-0001", { type: "rule" })` rejects with `NOT_FOUND`.
  - "search ranks title first": `search({ q: "closure" })` returns REQ-0002 (title hit) before items with only a statement hit; scores match the contract.
  - "search hides rejected": after rejecting a new item, `search` without `status` does not return it; with `status: "rejected"` it does.
  - "search rejects empty q": `search({ q: "  " })` rejects with `VALIDATION_FAILED`, `details.path: "q"`.
  - "human create starts draft": `createItem({ type: "requirement", title, statement, kind: "functional", priority: "low" })` as `HUMAN` returns `REQ-0004`, `status: "draft"`, `source: "human"`, `version: 1`; `writes` is `[{ path: ".spec/project.json", action: "update" }, { path: ".spec/items/requirement/REQ-0004.json", action: "create" }]`; `auditRecord.operation` is `item.create`.
  - "agent create starts proposed": same input as `AGENT_A` gives `status: "proposed"`, `source: "inferred"`, `confidence: 0.5`.
  - "agent confidence capped": `AGENT_A` with `confidence: 0.95` and `source: "imported"` stores `0.8`; with source `inferred` it stores `0.6`.
  - "agent cannot claim human source": `AGENT_A` with `source: "human"` rejects with `VALIDATION_FAILED`, `details.path: "source"`.
  - "read-only input field": `createItem({ …, status: "approved" })` rejects with `VALIDATION_FAILED`, rule `consistency`.
  - "unknown evidence": `evidence: ["EVD-0099"]` rejects with `NOT_FOUND`, `details.id: "EVD-0099"`.
  - "duplicate API": `createItem({ type: "api", method: "POST", path: "/members/{id}/close", … })` rejects with `VALIDATION_FAILED`, rule `unique`, `details.existing: "API-0001"`.
  - "dry run writes nothing": `createItem(input, { dryRun: true })` returns `result.item.id === "REQ-0004"`, `auditRecord: null`, and `snapshotSpec` is unchanged; a real call afterwards also gets `REQ-0004`.
  - "agent without read": `writeAgents` with `agent-a: []`; `AGENT_A` `getProject()` rejects with `PERMISSION_DENIED`.
  - "one audit record per mutation": three `createItem` calls add exactly three audit records and `readAudit().verified` is `true` (AC-10, service part).

- [x] T007 Add idempotency to `mutate` (contract §2.6).
  Tests in `test/spec-service.test.js`, group "idempotency":
  - "same key same payload": two `createItem(input, { idempotencyKey: "k1" })` calls return the same `result.item.id`; one item file and one audit record are added; the second result deep-equals the first.
  - "same key different payload": a third call with key `k1` and another title rejects with `IDEMPOTENCY_MISMATCH`, `details.idempotencyKey: "k1"`.
  - "keys are per actor": `AGENT_A` and `AGENT_B` both using `k1` with the same input create two items.
  - "dry run not stored": a dry run with `k2`, then a real call with `k2` and a different title succeeds.
  - "bad key": `idempotencyKey: "a b"` rejects with `VALIDATION_FAILED`, `details.path: "options.idempotencyKey"`.
  - "cache cap": after 1,001 stored keys (write the cache file directly with 1,000 entries, then make one call), the file holds 1,000 entries and the oldest is gone.
  - "deleted cache is safe": delete `.spec/.cache/idempotency.json`; the next call with a new key works.

- [x] T008 Add `transition` and `addReview` (contract §4).
  Tests in `test/lifecycle.test.js`, group "service transitions":
  - "AC-12 non-human approve writes nothing": `AGENT_A` creates REQ-0004 (`proposed`); take `snapshotSpec`; `AGENT_A` `transition("REQ-0004", { action: "approve", rationale: "ok", evidence: ["EVD-0001"] })` rejects with `HUMAN_APPROVAL_REQUIRED`; snapshot unchanged and audit count unchanged.
  - "human approves with evidence": `HUMAN` approves REQ-0004 with rationale and `evidence: ["EVD-0001"]`; `status: "approved"`, `version: 2`, `evidence` contains `EVD-0001`, `auditRecord.operation: "item.transition"`, `details.action: "approve"`.
  - "approve without evidence": `HUMAN` creates and proposes REQ-0004 with no evidence; approve with rationale rejects with `EVIDENCE_REQUIRED`.
  - "approve with rejected evidence only": evidence EVD-0004 added by `AGENT_A` and then rejected by `HUMAN`; approve citing only it rejects with `EVIDENCE_REQUIRED`.
  - "approve with missing evidence id": rejects with `NOT_FOUND`, `details.id: "EVD-0099"`.
  - "check order": an agent approving a `draft` item gets `HUMAN_APPROVAL_REQUIRED`; a human approving a `draft` item gets `INVALID_TRANSITION`; a human approving a `proposed` item with no evidence and `rationale: ""` gets `EVIDENCE_REQUIRED`; with evidence and `rationale: ""` gets `RATIONALE_REQUIRED`.
  - "agent approve on missing id returns HUMAN_APPROVAL_REQUIRED": `AGENT_A` approves `REQ-0099`; rejects with `HUMAN_APPROVAL_REQUIRED`, nothing written.
  - "human approve on missing id returns NOT_FOUND": `HUMAN` approves `REQ-0099`; rejects with `NOT_FOUND`, `details.id: "REQ-0099"`.
  - "human approves own item": `HUMAN` creates, proposes and approves; it succeeds.
  - "agent proposes own draft only": an item created by `HUMAN` as `draft`; `AGENT_A` `propose` rejects with `PERMISSION_DENIED`.
  - "reject and rework": `HUMAN` rejects a proposed item with a rationale (`status: "rejected"`, review verdict `reject`); `AGENT_A` (creator) `rework` returns it to `draft`.
  - "deprecate approved": `HUMAN` deprecates REQ-0002 with a rationale; `status: "deprecated"`; a second deprecate rejects with `INVALID_TRANSITION`.
  - "AC-13 self review": `writeAgents` gives `agent-a` `review` (otherwise `PERMISSION_DENIED` comes first); `AGENT_A` creates REQ-0004; `AGENT_A` `addReview("REQ-0004", { verdict: "approve", comment: "looks fine" })` rejects with `SELF_REVIEW_FORBIDDEN`, `details: { id: "REQ-0004", actor: "agent-a" }`; nothing written.
  - "advisory review": `agent-b` has `review`; its review is stored with `advisory: true`, status still `proposed`, `version` + 1, audit `item.review`.
  - "review needs permission": `AGENT_B` without `review` rejects with `PERMISSION_DENIED`.
  - "history cap": 55 human reviews on a draft item leave 50 history entries, the newest last.

- [x] T009 Add `updateItem` and the change set methods `createChangeset`, `getChangeset`, `listChangesets`, `reviewChangeset`, `applyChangeset` (contract §4, §6).
  Tests in `test/changesets.test.js`:
  - "draft updates in place": `HUMAN` `updateItem` on a draft REQ-0004 with `{ title: "New" }` returns `changeset: null`, `version: 2`, audit `item.update`.
  - "agent edits only its own": `AGENT_A` `updateItem` on a draft created by `HUMAN` rejects with `PERMISSION_DENIED`.
  - "read-only patch field": `{ status: "approved" }` rejects with `VALIDATION_FAILED`, rule `consistency`.
  - "empty patch": `{}` rejects with `VALIDATION_FAILED`, rule `required`, path `patch`.
  - "approved edit opens change set": `updateItem("REQ-0001", { statement: "…" })` returns `changeset.id === "CS-0001"`, `status: "open"`, one `update` op with `baseVersion: 2`; REQ-0001 file bytes unchanged; audit `changeset.create`.
  - "deprecated cannot update": rejects with `INVALID_TRANSITION`.
  - "create needs rationale": `createChangeset({ title: "x", rationale: "", operations: [...] })` rejects with `RATIONALE_REQUIRED`.
  - "stale base at create": `baseVersion: 1` for REQ-0001 rejects with `VERSION_CONFLICT`, `details.currentVersion: 2`.
  - "apply updates item": `HUMAN` `applyChangeset("CS-0001")` gives REQ-0001 `version: 3`, history entry `{ action: "changeset-apply", changeset: "CS-0001" }`, change set `status: "applied"` with `appliedBy` and `appliedAt`; exactly one new audit record `changeset.apply` with `details.outcome: "applied"` and `details.updated: ["REQ-0001"]`.
  - "agent cannot apply": `AGENT_A` `applyChangeset` rejects with `HUMAN_APPROVAL_REQUIRED`.
  - "conflict on apply": two change sets on REQ-0001 at version 2; apply the first; applying the second rejects with `VERSION_CONFLICT`, `details.conflicts[0]` equal to `{ target: "REQ-0001", baseVersion: 2, currentVersion: 3 }`; the second change set file has `status: "conflicted"`; one audit record with `details.outcome: "conflicted"`.
  - "dry-run conflict writes nothing": the same conflict under `dryRun` rejects with `VERSION_CONFLICT` and the snapshot is unchanged.
  - "apply create and link": a change set with a `create` op (evidence `EVD-0001`) and a `link` op from REQ-0001 to the new item; after apply the new item is `approved` with an approve review, the link is `approved`, and `details.created` lists both IDs.
  - "create op needs evidence": a `create` op with `evidence: []` rejects the whole apply with `EVIDENCE_REQUIRED`, `details.operation: 0`; snapshot unchanged.
  - "applied cannot reapply": a second apply rejects with `INVALID_TRANSITION`.
  - "self review of change set": `AGENT_A` creates a change set; `AGENT_A` (with `review`) `reviewChangeset` rejects with `SELF_REVIEW_FORBIDDEN`.
  - "agent cannot reject change set": `AGENT_B` with `review` and verdict `reject` rejects with `HUMAN_APPROVAL_REQUIRED`.
  - "human reject needs comment": `HUMAN` reject with `comment: ""` rejects with `RATIONALE_REQUIRED`; with a comment the change set becomes `rejected`.

- [x] T010 Add `createLink`, `transitionLink`, `removeLink` (contract §5).
  Tests in `test/spec-service.test.js`, group "links":
  - "human link with evidence is approved": `createLink({ from: "REQ-0002", to: "RULE-0001", type: "governed-by", evidence: ["EVD-0001"], rationale: "Same rule" })` gives `LINK-0005`, `status: "approved"`.
  - "human link without evidence is proposed".
  - "agent link is proposed": even with evidence and rationale.
  - "duplicate link": repeating LINK-0001's `(from, to, type)` rejects with `VALIDATION_FAILED`, rule `unique`, `details.existing: "LINK-0001"`.
  - "missing endpoint": `to: "RULE-0099"` rejects with `NOT_FOUND`.
  - "code ref not checked": `to: "code:src/nowhere.js#x"` is accepted.
  - "agent removes own proposed link only": `AGENT_A` removing LINK-0001 rejects with `PERMISSION_DENIED`; removing its own proposed link deletes the file; `writes` is `[{ path: ".spec/links/LINK-0005.json", action: "delete" }]`.
  - "approve link": `HUMAN` `transitionLink` approve on a proposed link with rationale and evidence gives `approved`; audit `link.transition`.

- [x] T011 Add `createClarification`, `answerClarification`, and the withdraw rule in `updateItem` (contract §7).
  Tests in `test/spec-service.test.js`, group "clarifications":
  - "agent asks": `AGENT_A` `createClarification({ target: "REQ-0001", question: "Which officers count as authorized?" })` gives `CLAR-0001`, `state: "open"`, `status: "proposed"`, `title` equal to the question.
  - "long question title": a 120-character question gives a title of at most 80 characters ending at a word boundary.
  - "missing target": `target: "REQ-0099"` rejects with `NOT_FOUND`.
  - "human answers": `answerClarification("CLAR-0001", { answer: "Branch managers" })` sets `state: "answered"`, `answeredBy: HUMAN`, `answeredAt` = fixed clock; audit `clarification.answer`.
  - "agent cannot answer": rejects with `PERMISSION_DENIED`.
  - "answer twice": second answer rejects with `INVALID_TRANSITION`.
  - "withdraw": creator `AGENT_A` `updateItem("CLAR-0001", { state: "withdrawn" })` works on an open clarification; `{ state: "answered" }` through `updateItem` rejects with `VALIDATION_FAILED`, rule `consistency`.

- [x] T012 Add `addEvidence` (contract §8).
  Tests in `test/spec-service.test.js`, group "evidence". Inputs use the contract §8 shape: `{ kind, locator: { path, startLine, endLine, url }, excerpt, model, attachTo }`.
  - "code evidence": `HUMAN` `addEvidence({ kind: "code", locator: { path: "src/transactions.js", startLine: 1, endLine: 1 } })` gives `EVD-0004`, `status: "approved"`, `contentHash` = `"sha256:" + sha256('const ALLOWED_STATES = ["ACTIVE", "CLOSURE_REQUESTED", "CLOSED"];')`, `excerpt` equal to that line; audit `evidence.add`.
  - "CRLF same hash": rewrite the file with CRLF line endings; adding the same range returns EVD-0004 with `deduplicated: true` and `writes: []`.
  - "dedup existing": `src/membership.js` lines 8–11 returns `EVD-0003`, `deduplicated: true`, `auditRecord: null`.
  - "agent evidence proposed": `AGENT_A` adding `src/routes.js` line 6 gives `status: "proposed"`.
  - "secret redacted": a temp file `src/config.js` with `const k = "AKIAABCDEFGHIJKLMNOP";`; the excerpt contains `[REDACTED]` and not `AKIA`; `contentHash` is the hash of the original line.
  - "excerpt cap": 30 lines of 40 characters gives an excerpt of 500 characters.
  - "outside root": `path: "../outside.js"` rejects with `PATH_OUTSIDE_ROOT`.
  - "missing file": rejects with `NOT_FOUND`.
  - "bad range": `endLine` past the end rejects with `VALIDATION_FAILED`, rule `max`, path `endLine`; `startLine: 0` gives rule `min`.
  - "too large": set `settings.scan.maxFileBytes` to 1024 (the schema minimum) in `project.json` and add a 1,500-byte file; rejects with `PAYLOAD_TOO_LARGE`.
  - "llm evidence": `HUMAN` `addEvidence({ kind: "llm", excerpt: "Model says X", model: "m" })` is `proposed`, `source: "inferred"`, `confidence` ≤ 0.6.
  - "url must be http": a `human-note` with `locator.url: "file:///etc/passwd"` rejects with `VALIDATION_FAILED`.

- [x] T013 Add `doctor` (contract §3).
  Tests in `test/spec-service.test.js`, group "doctor":
  - "clean fixture": `doctor()` returns `ok: true` and 8 checks, all `ok`.
  - "not initialized": an empty temp dir gives `store-initialized` `ok: false` and the other store checks "skipped".
  - "broken chain": edit the `summary` of audit line 1 after two mutations; `audit-chain` fails with `brokenAt: 1`.
  - "dangling reference": delete `EVD-0003.json`; `references` lists `{ from: "LINK-0004", ref: "EVD-0003" }`.
  - "low counter": set `counters.REQ` to 1; `counters` fails with `maxInUse: 3`.
  - "stale lock": create `.spec/.lock` and set its mtime 11 minutes back with `utimes`; `lock` fails.
  - "partial apply": write an `open` CS-0001 and add `{ action: "changeset-apply", changeset: "CS-0001" }` to REQ-0001 history by hand; `changesets` fails with `ids: ["CS-0001"]`.
  - "corrupt file reported, not thrown": write `{` to REQ-0002's file; `doctor()` resolves with `files-valid` failing and the path in `details.errors`.

## Phase 4: Converge

- [x] T014 Add a stub for each method in contract §9 that throws `SpecError("INTERNAL", "<method> is not available yet", { owner: "spec 0xx" })`. Owner specs replace the stubs.
  - Test "later methods are stubs": `service.sync()` rejects with `INTERNAL` and `details.owner: "spec 014"`.
- [x] T015 Run `npm test`. All new and existing tests pass. Run `git diff --check`. Result 2026-12-16: 255 of 255 pass on Node 26.15.0 (121 before this spec); `git diff --check` clean.
- [x] T016 Update [docs/platform-specification.md](../../docs/platform-specification.md) with a short "Service layer" section pointing to the contract, and mark spec 009 items in [checklists/requirements.md](checklists/requirements.md).
