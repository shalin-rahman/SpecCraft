# Feature Specification: Item lifecycle and service layer

**Feature Branch**: `009-item-lifecycle`
**Created**: 2026-11-27
**Status**: Implemented, 2026-12-16
**Scope**: [product scope](../../docs/product-scope.md) §6.4 (lifecycle), §6.5 (actors and permissions), §6.6 (service layer), §6.7 (change sets), §6.8 (error codes), §6.10 (evidence), §9 (security rules)
**Covers**: FR-002, FR-003, FR-004, FR-009, FR-020; acceptance criteria AC-10 (service part), AC-12, AC-13
**Depends on**: [spec 008](../008-spec-store/spec.md) (store, schema, errors)

## Summary

Add one service module, `src/spec-service.js`, that every interface calls. It enforces the item lifecycle, the actor rules, agent permissions, change sets for approved items, reviews, clarifications and evidence capture. Every mutation runs under the store lock, writes one audit record, and supports `dryRun` and `idempotencyKey`. Method contracts are in [contracts/service.md](contracts/service.md).

This spec implements the core methods. Methods for review, reverse engineering, sync, impact, context and Spec Kit are listed in the contract with their owner spec, which implements them.

## User Scenarios & Testing

### User Story 1 - Agent proposes, human approves (Priority: P1)

A coding agent proposes a requirement through the service. It lands at `proposed`. The agent cannot approve it. A human approves it with a rationale and evidence.

**Independent Test**: An agent actor calls `createItem`; status is `proposed`. The agent calls `transition(id, { action: "approve", … })`; it fails with `HUMAN_APPROVAL_REQUIRED` and no file or audit line changes (AC-12). A human calls the same with rationale and evidence; status is `approved`, version is 2, and the audit log has two records.

### User Story 2 - Agents review, but not their own work (Priority: P1)

A second agent with `review` permission records an advisory review. The agent that proposed the item cannot review it.

**Independent Test**: Agent A proposes REQ-0001. Agent A calls `addReview`; it fails with `SELF_REVIEW_FORBIDDEN` (AC-13). Agent B with `review` permission calls `addReview`; the review is stored with `advisory: true` and the status is unchanged.

### User Story 3 - Approved items change only through change sets (Priority: P1)

A developer edits an approved requirement. The item does not change. A change set opens. A human applies it, and the item moves to the next version.

**Independent Test**: `updateItem` on approved REQ-0001 returns a change set `CS-0001` with status `open`; REQ-0001 bytes are unchanged. `applyChangeset("CS-0001")` by a human updates REQ-0001 to version 3. A second change set built on version 2 then fails to apply with `VERSION_CONFLICT` and becomes `conflicted`.

### User Story 4 - Ask and answer questions (Priority: P2)

An agent finds an unclear requirement and asks a question. A human answers it.

**Independent Test**: An agent calls `createClarification({ target: "REQ-0001", question })`; a `CLAR` item is created with `state: "open"`. A human calls `answerClarification`; `state` becomes `answered` with `answeredBy` and `answeredAt` set.

### User Story 5 - Evidence from the repository (Priority: P2)

A human attaches lines of a source file as evidence. The excerpt is redacted and the content hash lets sync detect a change later.

**Independent Test**: `addEvidence({ kind: "code", path: "src/transactions.js", startLine: 1, endLine: 1 })` in the fixture creates `EVD-0004` whose `contentHash` equals `sha256:` of that line and whose excerpt is that line. Adding `src/membership.js` lines 8–11 returns the existing `EVD-0003` with `writes: []`. A path `../outside.js` fails with `PATH_OUTSIDE_ROOT`.

### User Story 6 - Safe retries (Priority: P2)

An MCP client times out and retries the same call. The item is created once.

**Independent Test**: Two `createItem` calls with the same input and `idempotencyKey: "k1"` return the same ID; one file and one audit record exist. A third call with key `k1` and a different title fails with `IDEMPOTENCY_MISMATCH`.

## Requirements

### Lifecycle

- **FR-001**: The item lifecycle MUST be exactly product scope §6.4: `draft -propose-> proposed -approve-> approved -deprecate-> deprecated`, `proposed -reject-> rejected -rework-> draft`. Any other move fails with `INVALID_TRANSITION`, `details: { id, status, action }`.
- **FR-002**: A new item MUST start at `draft` only when the actor is human and `source` is `human`. Every other item starts at `proposed`.
- **FR-003**: `approve`, `reject` and `deprecate` MUST need a human actor. A non-human actor gets `HUMAN_APPROVAL_REQUIRED` before any check except the action name, including whether the item exists, and nothing is written. The full check order is actor, existence, state, evidence, rationale ([contracts/service.md](contracts/service.md) §4, `transition`).
- **FR-004**: `approve`, `reject` and `deprecate` MUST need a non-empty trimmed `rationale` (`RATIONALE_REQUIRED`). `approve` MUST also need at least one evidence ID on the item, after adding `evidence` from the call, that exists and is not `rejected` (`EVIDENCE_REQUIRED`). Evidence items are exempt from the evidence check.
- **FR-005**: `propose` MUST be allowed for a human, or for an agent that created the item and has `propose` permission. `rework` MUST be allowed for a human, or for the agent that created the item.
- **FR-006**: A human MAY approve an item they created. Self-review is refused only for non-human reviewers (FR-014). This keeps single-developer projects usable.
- **FR-007**: Each transition MUST bump `version`, set `updatedAt` and `updatedBy`, add a `history` entry, and for `approve` and `reject` add a non-advisory review with the rationale as comment.

### Edits and change sets

- **FR-008**: `updateItem` on a `draft` or `proposed` item MUST patch it in place. On an `approved` item it MUST NOT change the item; it MUST create an open change set with one `update` operation (`baseVersion` = current version) and return it. On `rejected` or `deprecated` it fails with `INVALID_TRANSITION`.
- **FR-009**: An agent MAY update in place only items it created that are `draft` or `proposed`; otherwise `PERMISSION_DENIED`. Any agent with `propose` MAY open a change set.
- **FR-010**: `applyChangeset` MUST need a human actor (`HUMAN_APPROVAL_REQUIRED`) and an `open` change set (`INVALID_TRANSITION`). It MUST check every target's version against `baseVersion` first. If any moved, it MUST set the change set to `conflicted` with a `conflicts` list, append one audit record, and then fail with `VERSION_CONFLICT`, `details.conflicts`. Otherwise it MUST validate all operations, then apply them in order, then set the change set to `applied`.
- **FR-011**: Items created or linked by an applied change set MUST be `approved`, with the change set rationale as the approval rationale. A `create` or `link` operation with no evidence fails the whole apply with `EVIDENCE_REQUIRED` before any write.

### Reviews

- **FR-012**: `addReview(id, { verdict, comment })` MUST store `{ reviewer, verdict, comment, at, advisory }`. `advisory` is `true` for non-human reviewers. A review never changes `status`.
- **FR-013**: An agent MUST have `review` permission (`PERMISSION_DENIED`).
- **FR-014**: A non-human reviewer that created the item, or that appears in its `history` with action `propose`, MUST get `SELF_REVIEW_FORBIDDEN`. The same rule applies to `reviewChangeset` for the change set creator.

### Actors and permissions

- **FR-015**: `createSpecService({ root, clock, actor })` MUST take one actor `{ id, kind }` for the whole instance. Adapters build one service per request or session.
- **FR-016**: Agent permissions MUST come from `.spec/agents.json`, re-read on each call. A missing file means every agent has `read` and `propose`. Human and system actors pass every permission check. No permission grants `approve`.
- **FR-017**: Read methods MUST need `read` for agents.

### Mutations

- **FR-018**: Every mutating method MUST accept `{ dryRun = false, idempotencyKey }` as its last argument and return `{ result, writes, auditRecord }`. `writes` lists `{ path, action }` with repository-relative paths and `action` one of `create | update | delete`.
- **FR-019**: Every non-dry-run mutation MUST run inside one `store.withLock` call and append exactly one audit record (AC-10). A dry run MUST validate and run every check, write nothing, and return `auditRecord: null`.
- **FR-020**: An idempotency key MUST be scoped to the actor ID. The same key and the same payload MUST return the stored response without writing. The same key with a different payload MUST fail with `IDEMPOTENCY_MISMATCH`. Keys are kept in `.spec/.cache/idempotency.json`, newest 1,000.
- **FR-021**: Cross-file checks MUST run in the service: evidence IDs exist; link endpoints that are item IDs exist; clarification targets exist; API `(method, path)` is unique among non-rejected, non-deprecated API items; a non-rejected link with the same `(from, to, type)` does not exist.

### Clarifications and evidence

- **FR-022**: `createClarification` MUST create a `CLAR` item with `state: "open"`. `answerClarification` MUST need a human (`PERMISSION_DENIED` for agents) and an `open` clarification (`INVALID_TRANSITION`).
- **FR-023**: `addEvidence` for `code`, `test` and `doc` MUST resolve the path with `resolveInsideRoot` (`PATH_OUTSIDE_ROOT`), read the lines, hash the full located text with SHA-256 after converting CRLF to LF, and store an excerpt of at most 500 characters after `redactSecrets`. Evidence added by a human is stored `approved`; evidence added by an agent or system is `proposed`.
- **FR-024**: Adding evidence with the same `kind`, `path`, line range and `contentHash` as an existing non-rejected evidence item MUST return that item with `writes: []` and no audit record.

### Shared helpers

- **FR-025**: `src/redaction.js` MUST export `SECRET_LITERAL_PATTERN` (moved from `src/security-review.js`, which then imports it) and `redactSecrets(text, { env })`.
- **FR-026**: `src/path-guard.js` MUST export `resolveInsideRoot(root, input, { mustExist })` with the same lexical and realpath checks as `src/platform-http.js` lines 102–115. Spec 011 switches the HTTP server to it.

### Compatibility

- **FR-027**: `src/spec-model.js`, `src/knowledge-graph.js` and their tests MUST keep working unchanged. The mapping from item status to graph review state (product scope §6.4) is a pure function in `src/lifecycle.js`; `transitionReviewState` is not called by the service.

## Edge Cases

- Approve with `evidence: ["EVD-0099"]` that does not exist: `NOT_FOUND`, `details.id: "EVD-0099"`, nothing written.
- Approve where the only evidence is `rejected`: `EVIDENCE_REQUIRED`.
- Rationale of only spaces: `RATIONALE_REQUIRED`.
- `updateItem` with `status` in the patch: `VALIDATION_FAILED`, rule `consistency`, message "read-only field; use transition".
- `updateItem` with an empty patch: `VALIDATION_FAILED`, rule `required`, path `patch`.
- Two humans open change sets on the same item at the same version. The first applies. The second fails with `VERSION_CONFLICT` and becomes `conflicted`. The author opens a new change set on the new version.
- `idempotencyKey` used with `dryRun: true`: nothing is stored.
- Agent ID present in `agents.json` with `permissions: []`: the agent cannot even read.
- `agents.json` invalid: `STORE_CORRUPT` for every agent call; human calls still work.
- Evidence line range past the end of the file: `VALIDATION_FAILED`, path `endLine`, rule `max`.
- Evidence file larger than `settings.scan.maxFileBytes`: `PAYLOAD_TOO_LARGE`.
- Evidence path that is a symlink pointing outside the root: `PATH_OUTSIDE_ROOT` (realpath check).
- History over 50 entries: the oldest is dropped; the audit log keeps the full trail.
- Process crash during `applyChangeset` after some item files were written: the change set stays `open`. `doctor` reports it as "partially applied" because a target's history names the change set. A human finishes by hand. (v1 has no multi-file transaction.)

## Success Criteria

- **SC-001**: AC-12 and AC-13 pass in `test/lifecycle.test.js`.
- **SC-002**: Every mutating method in [contracts/service.md](contracts/service.md) owned by this spec has a test that checks its audit record and a dry-run test that checks no file changed.
- **SC-003**: `npm test` passes with every existing test file unchanged. Tests that cover `src/security-review.js` still pass after `SECRET_LITERAL_PATTERN` moves to `src/redaction.js`.
