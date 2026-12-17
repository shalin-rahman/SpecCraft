# Tasks: `.spec/` store

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md)
**Status**: Implemented, 2026-12-16

Format: `[ID] [P?] [Story] Description`. `[P]` tasks touch different files and can run in parallel. Each task names its test file, test names and the assertion that proves it.

## Phase 1: Shared fixture

- [x] T001 [P] Create `test/fixtures/membership-app/` with the files below. It is used by specs 008–019. Item files are written with `stableStringify` output format (sorted keys, 2-space indent, LF, trailing newline). Add `test/fixtures/membership-app/README.md` with one line: "Fixture for SpecCraft tests. Built from the membership-closure example in docs/requirements-engineering-evaluation.md section 7. Do not run this code outside tests."

  **`docs/requirements.md`** (input for review and import; not yet in `.spec/`):

  ```markdown
  # Membership requirements

  ## REQ-104 Close membership
  A member may close membership only when the outstanding balance is zero and an authorized officer approves the closure.

  ## REQ-121 Transactions after closure
  A closed member may create transactions for 30 days after closure.

  ## REQ-130 Fast processing
  The system should process membership requests quickly.

  ## REQ-140 Monthly statement
  A statement is generated every month.
  ```

  REQ-121 contradicts REQ-104's intent. REQ-130 has a vague term and no measure. REQ-140 has no actor and no acceptance criteria.

  **`src/membership.js`**:

  ```js
  export const MEMBER_STATES = ["ACTIVE", "CLOSURE_REQUESTED", "CLOSED"];

  export function requestClosure(member) {
    if (member.state !== "ACTIVE") throw new Error("Only active members can request closure");
    return { ...member, state: "CLOSURE_REQUESTED" };
  }

  export function closeMembership(member) {
    if (member.balance !== 0) throw new Error("Outstanding balance must be zero");
    return { ...member, state: "CLOSED", closedAt: new Date().toISOString() };
  }

  export function reopenMembership(member) {
    if (member.state !== "CLOSED") throw new Error("Only closed members can be reopened");
    return { ...member, state: "ACTIVE", closedAt: null };
  }
  ```

  `closeMembership` checks the balance but not officer approval (partial). `reopenMembership` has no requirement (undocumented).

  **`src/transactions.js`**:

  ```js
  const ALLOWED_STATES = ["ACTIVE", "CLOSURE_REQUESTED", "CLOSED"];

  export function createTransaction(member, amount) {
    if (!ALLOWED_STATES.includes(member.state)) throw new Error("Member cannot transact");
    if (amount <= 0) throw new Error("Amount must be positive");
    return { memberId: member.id, amount };
  }
  ```

  Allowing `CLOSED` contradicts approved REQ-0003.

  **`src/routes.js`**:

  ```js
  import { closeMembership, reopenMembership } from "./membership.js";
  import { createTransaction } from "./transactions.js";

  export const routes = [
    { method: "POST", path: "/members/:id/close", handler: closeMembership },
    { method: "POST", path: "/members/:id/reopen", handler: reopenMembership },
    { method: "POST", path: "/members/:id/transactions", handler: createTransaction }
  ];
  ```

  **`test/membership.test.js`**:

  ```js
  import test from "node:test";
  import assert from "node:assert/strict";
  import { closeMembership } from "../src/membership.js";

  test("closes a membership with zero balance", () => {
    // Given an active member with zero balance
    const member = { id: "M1", state: "CLOSURE_REQUESTED", balance: 0 };
    // When the member is closed
    const closed = closeMembership(member);
    // Then the state is CLOSED
    assert.equal(closed.state, "CLOSED");
  });
  ```

  `npm test` runs `node --test`, whose default patterns load every `.js` file under any `test/` folder. That includes these fixture files. This is fine: the fixture modules only export functions, and this one test passes. Fixture code MUST stay free of side effects at import time.

  **`.spec/project.json`**: `name: "membership-app"`, `createdAt: "2026-11-27T10:00:00.000Z"`, counters `REQ: 3, RULE: 1, WF: 1, API: 1, EVD: 3, LINK: 4`, all others 0, default settings.

  **`.spec/audit.jsonl`**: empty file.

  **Items.** All have `createdAt` and `updatedAt` `"2026-11-27T10:00:00.000Z"`, `createdBy` and `updatedBy` `{ "id": "fixture-owner", "kind": "human" }`, `source: "human"`, `confidence: 1`, `tags: ["membership"]`. Approved items have `version: 2`, `history: [{ version: 1, action: "create", … }, { version: 2, action: "approve", … }]` and `reviews: [{ reviewer: fixture-owner human, verdict: "approve", comment: "Fixture approval", advisory: false, at: <same time> }]`.

  | ID | Type | Status | Key fields |
  | --- | --- | --- | --- |
  | REQ-0001 | requirement | approved | title "Close membership with zero balance and officer approval"; statement = REQ-104 text; `kind: functional`, `priority: high`, `actors: ["member", "authorized officer"]`; `acceptanceCriteria`: AC-1 given "an active member with zero balance and an officer approval" when "the member closes membership" then "the state becomes CLOSED"; AC-2 given "a member with a non-zero balance" when "the member closes membership" then "the closure is refused"; AC-3 given "a member with zero balance and no officer approval" when "the member closes membership" then "the closure is refused"; `evidence: ["EVD-0001"]` |
  | REQ-0002 | requirement | approved | title "Record a closure reason"; statement "When an officer approves a closure, the officer records a closure reason from a fixed list."; `kind: functional`, `priority: medium`, `actors: ["authorized officer"]`; one AC; `evidence: ["EVD-0001"]`. No code implements it (missing) |
  | REQ-0003 | requirement | approved | title "No transactions after closure"; statement "A closed membership must not accept new transactions."; `kind: constraint`, `priority: high`; one AC; `evidence: ["EVD-0001"]` |
  | RULE-0001 | rule | approved | `ruleKind: authorization`, `condition: "balance = 0 and officer approval recorded"`, `consequence: "closure allowed"`; `evidence: ["EVD-0001"]` |
  | WF-0001 | workflow | approved | states ACTIVE, CLOSURE_REQUESTED, OFFICER_APPROVED, CLOSED (terminal), REJECTED (terminal); `initialState: "ACTIVE"`; transitions ACTIVE→CLOSURE_REQUESTED "request closure", CLOSURE_REQUESTED→OFFICER_APPROVED "officer approves" guard "balance = 0", CLOSURE_REQUESTED→REJECTED "officer rejects", OFFICER_APPROVED→CLOSED "close"; `evidence: ["EVD-0001"]` |
  | API-0001 | api | approved | `method: "POST"`, `path: "/members/{id}/close"`, `responses: [{ status: 200, description: "Closed" }, { status: 409, description: "Balance not zero or no officer approval" }]`, `authorization: "member or officer"`; `evidence: ["EVD-0002"]` |
  | EVD-0001 | evidence | approved | `kind: "doc"`, `locator: { path: "docs/requirements.md", startLine: 3, endLine: 4 }`, excerpt = REQ-104 statement, `contentHash` = `sha256:` of lines 3–4 joined with `\n` (computed when the fixture is written) |
  | EVD-0002 | evidence | approved | `kind: "code"`, `locator: { path: "src/routes.js", startLine: 5, endLine: 5 }`, excerpt = that line, `contentHash` = `sha256:` of line 5 |
  | EVD-0003 | evidence | approved | `kind: "code"`, `locator: { path: "src/membership.js", startLine: 8, endLine: 11, symbol: "closeMembership" }`, excerpt = lines 8–11, `contentHash` = `sha256:` of lines 8–11 joined with `\n` |

  **Links** (all `status: "approved"`, `source: "human"`, `confidence: 1`, `version: 2`, `rationale: "Fixture link"`; LINK-0001 to LINK-0003 have `evidence: ["EVD-0001"]`, LINK-0004 has `evidence: ["EVD-0003"]`):

  | ID | from | type | to |
  | --- | --- | --- | --- |
  | LINK-0001 | REQ-0001 | governed-by | RULE-0001 |
  | LINK-0002 | REQ-0001 | constrained-by | WF-0001 |
  | LINK-0003 | REQ-0001 | exposes | API-0001 |
  | LINK-0004 | REQ-0001 | implemented-in | code:src/membership.js#closeMembership |

  **`expected.json`**: labelled outcomes other specs assert against:

  ```json
  {
    "review": { "vague": ["REQ-130"], "missingActor": ["REQ-140"], "missingAcceptanceCriteria": ["REQ-104", "REQ-121", "REQ-130", "REQ-140"], "contradiction": [["REQ-104", "REQ-121"]] },
    "sync": { "REQ-0001": "partial", "REQ-0002": "missing", "REQ-0003": "contradiction", "undocumented": ["code:src/membership.js#reopenMembership"] },
    "reverse": { "minCandidates": 3, "routes": ["POST /members/:id/close", "POST /members/:id/reopen", "POST /members/:id/transactions"] }
  }
  ```

  Test: `test/spec-store.test.js` "fixture store is valid": open the fixture with `createSpecStore`, `listItems()` returns 9 items, `listLinks()` returns 4, every item passes `validateItem`. Write this test as part of T007, once links can be listed.

## Phase 2: Errors, JSON, schema

- [x] T002 [P] [US1] Create `src/spec-errors.js` per plan "Module contracts". Tests in `test/spec-errors.test.js`:
  - "every code has http and exit": for each key in `ERROR_CODES`, `new SpecError(key, "m")` has `httpStatus` and `exitCode` equal to the table.
  - "unknown code throws": `new SpecError("NOPE", "m")` throws `TypeError`.
  - "envelope hides internals": `toErrorEnvelope(new Error("secret path C:\\x"))` deep-equals `{ error: { code: "INTERNAL", message: "Internal error", details: {} } }`.
  - "envelope keeps details": `toErrorEnvelope(new SpecError("NOT_FOUND", "No REQ-0009", { id: "REQ-0009" }))` keeps code, message and details.
- [x] T003 [P] [US2] Create `src/stable-json.js`. Tests in `test/stable-json.test.js`:
  - "sorts keys recursively": `stableStringify({ b: 1, a: { d: 2, c: 3 } })` equals `'{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n'`.
  - "keeps array order": `[3, 1, 2]` stays in order.
  - "same bytes for different insertion order": two objects with the same entries in different order give equal strings.
  - "rejects non-finite": `stableStringify({ a: NaN })` throws `TypeError`.
  - "parse strips BOM and CRLF": `parseStoredJson("\uFEFF{\r\n\"a\":1\r\n}", "x.json")` returns `{ a: 1 }`.
  - "parse error is STORE_CORRUPT": `parseStoredJson("{", ".spec/items/requirement/REQ-0001.json")` throws `SpecError` with `code: "STORE_CORRUPT"` and `details.path` equal to the given path.
- [x] T004 [US1] Create `src/spec-schema.js` per [data-model.md](data-model.md). Tests in `test/spec-schema.test.js`:
  - "formatId pads to four digits": `formatId("REQ", 7) === "REQ-0007"`, `formatId("REQ", 12345) === "REQ-12345"`.
  - "parseId rejects bad ids": `parseId("REQ-7")`, `parseId("REQ-00007")`, `parseId("REQ-0000")`, `parseId("XYZ-0001")` all return `null`.
  - "compareIds is numeric": `["REQ-10000", "REQ-9999"].sort(compareIds)` gives `["REQ-9999", "REQ-10000"]`.
  - "valid requirement passes": the fixture's REQ-0001 object passes.
  - "collects every failure": an item with no `title`, `status: "done"` and `confidence: 2` throws `VALIDATION_FAILED` whose `details.fields` contains `{ path: "title", rule: "required" }`, `{ path: "status", rule: "enum" }`, `{ path: "confidence", rule: "max" }`.
  - "unknown field rejected": adding `relatedRequirements: []` gives rule `unknown`.
  - "non-human confidence capped": `source: "reverse-engineered"`, `status: "proposed"`, `confidence: 0.9` fails with rule `max` at `confidence`.
  - "prefix must match type": `{ id: "RULE-0001", type: "requirement" }` fails with rule `consistency` at `id`.
  - "workflow references": a transition to an unknown state fails with rule `reference` at `transitions[0].to`; a workflow with no terminal state fails with `consistency` at `states`.
  - "evidence path rules": `locator.path: "../etc/passwd"` fails with rule `pattern`; `endLine < startLine` fails with `consistency`.
  - "clarification answered needs answer": `state: "answered"`, `answer: null` fails with `consistency`.
  - "finding resolved needs resolution": `state: "resolved"`, `resolution: null` fails with `consistency`.
  - "link endpoints": `{ from: "code:a.js", to: "code:b.js" }` fails with `consistency` (no item side); `type: "likes"` fails with `enum`.
  - "changeset operations": an `update` op without `baseVersion` fails with `required` at `operations[0].baseVersion`.
  - "agents.json rejects approve": `{ actors: [{ id: "agent:x", kind: "agent", createdAt: "2026-11-27T10:00:00.000Z", permissions: ["approve"] }] }` fails with `enum`; `kind: "human"` with id `agent:x` fails with `consistency`; a plain `token` key fails with `forbidden`.
  - "project schemaVersion": `validateProject({ schemaVersion: 2, … })` fails with `enum` at `schemaVersion`.

## Phase 3: Store

- [x] T004a [US1] Add an optional `lockPath` option to the `FileJobQueue` constructor in `src/file-job-queue.js`. The default stays `${filePath}.lock`. Tests in `test/file-job-queue.test.js`:
  - "lockPath option sets the lock file": with `lockPath` set, `withLock` creates that file while `fn` runs and not `${filePath}.lock`.
  - "default lock path is unchanged": without the option, the lock file is `${filePath}.lock`.
- [x] T005 [US1] Create `src/spec-store.js` with `createSpecStore`, `paths`, `isInitialized`, `init`, `readProject`, `writeProject`, `nextId`, `withLock`. Tests in `test/spec-store.test.js`:
  - "init creates layout": after `init({ name: "demo" })`, these exist: `.spec/project.json`, `.spec/items/`, `.spec/links/`, `.spec/changesets/`, `.spec/.cache/`, and `.spec/audit.jsonl` with size 0. Returns `created: true`.
  - "init updates gitignore": `.gitignore` contains lines `.spec/.cache/`, `.spec/.lock` and `.spec/audit.jsonl.lock` exactly once, and earlier content is kept.
  - "init is idempotent": second `init` returns `created: false`; the mtime and bytes of every file under `.spec/` and `.gitignore` are unchanged.
  - "init keeps existing items": create `.spec/items/requirement/REQ-0001.json` by hand with no `project.json`; `init` keeps the file.
  - "read before init": `readProject()` on an empty dir rejects with `STORE_NOT_INITIALIZED`.
  - "nextId increments and persists": inside `withLock`, two `nextId("REQ")` calls give `REQ-0001`, `REQ-0002`; a new store instance's `readProject().counters.REQ` is 2.
  - "lock file is .spec/.lock": while a `withLock` callback runs, `.spec/.lock` exists and `.spec/store.lock` does not; after it returns, `.spec/.lock` is gone.
  - "gitignore with trailing-slash-less cache line": a `.gitignore` that already has `.spec/.cache` (no slash) gets no second cache line.
  - "parallel nextId never repeats": 20 parallel `store.withLock(() => store.nextId("REQ"))` calls, from two store instances on the same root, give 20 distinct IDs.
- [x] T006 [US2][US3] Add `readItem`, `listItems`, `writeItem`. Tests:
  - "stable serialization": write REQ-0001, read the bytes, write the same item with keys in reverse order at the next version; the files differ only in the `version` line.
  - "byte identical for equal input": two stores in two temp dirs writing the same item give identical bytes.
  - "create with expectedVersion 0": returns `version: 1`; a second create with `expectedVersion: 0` rejects with `VERSION_CONFLICT`.
  - "concurrent update conflict" (AC-14): two parallel `withLock(() => writeItem({ item, expectedVersion: 1 }))` calls; one resolves with `version: 2`, the other rejects with `VERSION_CONFLICT` and `details: { id, expectedVersion: 1, currentVersion: 2 }`.
  - "invalid item not written": `writeItem` with a bad item rejects with `VALIDATION_FAILED` and no file appears.
  - "id mismatch is corrupt": a file `REQ-0001.json` containing `id: "REQ-0002"` makes `readItem("REQ-0001")` reject with `STORE_CORRUPT`, `details.reason: "id mismatch"`.
  - "not found": `readItem("REQ-0099")` rejects with `NOT_FOUND`.
  - "id with ../ is rejected with VALIDATION_FAILED": `readItem("../REQ-0001")`, `readLink("../../x")` and `readChangeset("CS-0001/..")` reject with `VALIDATION_FAILED` and no file outside `.spec/` is read.
  - "stale expectedVersion": `writeItem` with `expectedVersion: 5` on a version-1 item rejects with `VERSION_CONFLICT`, `details.currentVersion: 1`.
  - "list on empty store": after `init`, `listItems()` returns `[]`.
  - "list filters and sorts": with REQ-0002, REQ-0010, RULE-0001 (REQ-0010 deprecated), `listItems({ type: "requirement", status: "approved" })` returns `[REQ-0002]`; `listItems()` order is requirement before rule, REQ-0002 before REQ-0010.
  - "CRLF file is read": a file rewritten with CRLF reads fine.
  - "list 1000 items": write 1,000 requirements and list them. The 2,000 ms limit moved to `npm run bench`, metric `storeWriteListMs`, on 2026-12-17 (SC-002).
- [x] T007 [US1] Add `readLink`, `listLinks`, `writeLink`, `removeLink`, `readChangeset`, `listChangesets`, `writeChangeset`, `readCache`, `writeCache`, `revision`. Tests:
  - "links round trip": write LINK-0001; `listLinks({ from: "REQ-0001" })` returns it; `removeLink("LINK-0001")` deletes the file and returns the link; a second remove rejects with `NOT_FOUND`.
  - "changeset round trip": write CS-0001 with an `update` op; `listChangesets({ status: "open" })` returns it.
  - "cache name guard": `writeCache("../x.json", {})` rejects with `VALIDATION_FAILED`; `readCache("missing.json")` resolves `null`.
  - "store revision" (data model §9.1, store revision): `revision()` matches `^sha256:[0-9a-f]{64}$`; it is the same on two calls; it changes after `writeItem`; it does not change after `writeCache` or `appendAudit`; a copy of the fixture with CRLF item files gives the same value.
- [x] T008 [US4] Add `appendAudit`, `readAudit`, `verifyAudit` on top of `DurableAuditLog`. Tests:
  - "audit chain": three appends give sequences 1, 2, 3; record 2's `previousHash` equals record 1's `hash`; `verifyAudit()` returns `{ ok: true, records: 3 }`.
  - "caller cannot set chain fields": `appendAudit({ …, sequence: 99, hash: "x" })` stores `sequence: 1` and a real hash.
  - "tamper detected" (AC-10): edit the `summary` of line 2 on disk; `verifyAudit()` returns `{ ok: false, brokenAt: 2, reason: "hash mismatch" }`.
  - "deleted line detected": remove line 2; `verifyAudit()` returns `brokenAt: 3`, `reason: "previousHash mismatch"`.
  - "readAudit filters": with 5 records, `readAudit({ since: 2, limit: 2 })` returns sequences 3 and 4; `readAudit({ target: "REQ-0001" })` returns only that target's records.
  - "empty log": `verifyAudit()` returns `{ ok: true, records: 0 }`.

## Phase 4: Converge

- [x] T009 Run `npm test`; all old tests (51 at implementation time; 44 when drafted) and new tests pass. Run `git diff --check`. Result 2026-12-16: 121 of 121 pass on Node 26.15.0.
- [x] T010 Check that no file in `src/` changed other than the four new modules and the `lockPath` option in `src/file-job-queue.js` (`git status --short src`).
- [x] T011 Tick the checklist in [checklists/requirements.md](checklists/requirements.md) and set this spec's status to "Implemented, <date>".
