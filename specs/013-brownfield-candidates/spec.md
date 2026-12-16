# Feature Specification: Brownfield candidates with evidence

**Feature Branch**: `013-brownfield-candidates`
**Created**: 2026-11-27
**Status**: Implemented, 2026-12-16, with amendment A1 (guard rules, rejections that expire when code changes). SC-002 and SC-004 not measured yet.
**Scope**: [product scope](../../docs/product-scope.md) §4 (feature table row 013), §6 (shared contracts), §8 (quality targets)
**Covers**: FR-011 (reverse engineering from code), FR-012 (evidence on every candidate); acceptance criterion AC-06
**Depends on**: [spec 008](../008-spec-store/spec.md) (store, item schema, fixture), [spec 009](../009-item-lifecycle/spec.md) (service, `ctx.captureEvidence`, permissions), [spec 010](../010-cli/spec.md) (the `reverse` command row)

## Summary

`speccraft reverse` reads an existing codebase and proposes spec items a person can review. Each HTTP route becomes an `api` candidate. Each exported function becomes a `requirement` candidate. Each test becomes a `test-spec` candidate. Each `if (…) throw` guard in an exported JS/TS function becomes a `rule` candidate (amendment A1). Every candidate is `proposed`, has source `reverse-engineered`, has a confidence below 0.6, and carries at least one evidence record with a path, a line range and a content hash.

The run never creates a candidate for code that the spec already covers. It does not bring back a candidate a person rejected while the code behind it is unchanged; once those lines change, it may propose the candidate again and says which rejected items it replaces (amendment A1). A second run on unchanged code writes nothing.

New code: `src/evidence-provider.js` (the `CodeEvidenceProvider` port from decision D-06, and `BabelEvidenceProvider`), `src/reverse-engineer.js` (pure mapping from code facts to candidate drafts), and the `reverse` service method. Small parser changes add `endLine` to symbols and tests, set `exported` correctly, detect route tables, and record guards. Exact rules are in [data-model.md](data-model.md).

The current `reconstructCandidates` in `src/platform-services.js` stays until spec 011 removes `/api/reconstruct`. This spec does not touch it.

Out of scope for v1: guards in Python, guards that return instead of throwing, guards with an `else` branch, Python routes (Flask, FastAPI), entity and workflow candidates, and any LLM pass. Spec 014 keeps its own guard search for heuristic H2; it may reuse the guard facts from this spec but does not have to.

### Amendment A1 (2026-12-16)

The owner signed off plan decisions 3, 4, 5 and 7 on 2026-12-16, and changed two of them:

- Decision 3: guard → `rule` is a fourth candidate kind in v1 (User Story 4, FR-012, FR-014).
- Decision 7: a rejection blocks the same key only until the code behind it changes (User Story 2, FR-013). This uses the `contentHash` already stored on the rejected candidate's evidence, so no item field is added and decision 6 still holds.

Effects on existing behaviour: `reverse({})` with no `kinds` now also creates `rule` candidates; `kinds` accepts `guard`; result candidate entries gain `rejectedBefore`; on the fixture, a full run creates four more candidates and one more `covered` skip. Every existing caller (CLI `--kinds`, `POST /api/reverse` body, `test/helpers/reverse-fixture.js`) must accept the new kind.

## User Scenarios & Testing

### User Story 1 - Get candidates from an existing codebase (Priority: P1)

A developer adopts SpecCraft on a codebase with no spec. They run `speccraft reverse` and get a list of proposed items, each pointing at the code it came from, that they can approve or reject.

**Independent Test** (AC-06): On the fixture, `reverse({})` returns at least 3 candidates. Every candidate item has `status: "proposed"`, `source: "reverse-engineered"`, `confidence < 0.6`, and at least one evidence ID whose item has `locator.path`, `locator.startLine`, `locator.endLine` and a `contentHash` matching `^sha256:[0-9a-f]{64}$`. The three routes in `expected.json` `reverse.routes` each appear once, either as a candidate key or as a skipped key.

**Acceptance Scenarios**:

1. **Given** the fixture, **When** `reverse({})` runs, **Then** `POST /members/:id/reopen` and `POST /members/:id/transactions` become `api` candidates with paths `/members/{id}/reopen` and `/members/{id}/transactions`.
2. **Given** the fixture, **When** `reverse({})` runs, **Then** `POST /members/:id/close` is skipped with reason `covered` and `by: ["API-0001"]`, because API-0001 has the same method and path.
3. **Given** the fixture, **When** `reverse({})` runs, **Then** `closeMembership` is skipped with reason `covered` and `by: ["LINK-0004"]`.
4. **Given** the fixture, **When** `reverse({})` runs, **Then** the test "closes a membership with zero balance" becomes a `test-spec` candidate whose scenario SC-1 has given "an active member with zero balance", when "the member is closed", then "the state is CLOSED".

### User Story 2 - Repeat runs and rejections are respected (Priority: P1)

A reviewer rejects a candidate that is not a real requirement. Later someone runs `reverse` again. While the code is unchanged, the rejected candidate does not come back, and nothing already proposed is duplicated. When the code behind it changes, the candidate can come back, marked as replacing the rejected one, so the reviewer looks at the new code.

**Independent Test**: Run `reverse({})` twice. The second run returns `candidates: []`, `writes: []`, `auditRecord: null`, and one `exists` skip per first-run candidate. Reject one requirement candidate as a human and run again; its key is skipped with reason `rejected-before`. Change a line inside that function and run again; a new requirement candidate is created with `rejectedBefore` holding the rejected ID.

**Acceptance Scenarios**:

1. **Given** a completed run, **When** `reverse({})` runs again with no code change, **Then** no file under `.spec/` changes (compare `snapshotSpec` before and after).
2. **Given** a rejected `reverse-engineered` requirement linked to `code:src/membership.js#reopenMembership`, **When** `reverse({})` runs with `reopenMembership` unchanged, **Then** `reopenMembership` is skipped with reason `rejected-before` and `by` holds that requirement ID.
3. **Given** the same rejected requirement, **When** a line inside `reopenMembership` is edited and `reverse({})` runs, **Then** a new `requirement` candidate is created for `reopenMembership`, its result entry has `rejectedBefore: [<rejected ID>]`, and the rejected item is not changed.
4. **Given** the edited code and the new candidate from scenario 3, **When** `reverse({})` runs again, **Then** `reopenMembership` is skipped with reason `exists`.
5. **Given** the same rejected requirement, **When** only lines above `reopenMembership` change so the function moves but its text does not, **Then** `reopenMembership` is still skipped with reason `rejected-before`.

### User Story 3 - Limit a run (Priority: P2)

A developer wants candidates for one folder, or only routes.

**Independent Test**: `reverse({ paths: ["src/routes.js"], kinds: ["route"] })` returns only `api` candidates and only from `src/routes.js`.

**Acceptance Scenarios**:

1. **Given** `paths: ["../outside"]`, **When** `reverse` runs, **Then** it throws `PATH_OUTSIDE_ROOT` and writes nothing.
2. **Given** `kinds: ["class"]`, **When** `reverse` runs, **Then** it throws `VALIDATION_FAILED`, rule `enum`, path `kinds[0]`.
3. **Given** `options.dryRun: true`, **When** `reverse({})` runs, **Then** `result` lists the candidates it would create, `writes` lists the files, `auditRecord` is `null`, and `.spec/` is unchanged.
4. **Given** `kinds: ["guard"]`, **When** `reverse` runs, **Then** only `rule` candidates are created.

### User Story 4 - Get rule candidates from guards (Priority: P2, amendment A1)

A developer wants the checks the code enforces to show up as business rules a person can confirm or reject. Each `if (…) throw` guard in an exported function becomes a `rule` candidate that names the function, the condition it rejects and the error it throws.

**Independent Test**: On the fixture, `reverse({ kinds: ["guard"] })` returns four `rule` candidates and one `covered` skip. Every candidate has `ruleKind: "validation"`, a `condition` taken from the code, confidence 0.3, one evidence item covering the `if` statement's lines, and an `implemented-in` link to its function.

**Acceptance Scenarios**:

1. **Given** the fixture, **When** `reverse({ kinds: ["guard"] })` runs, **Then** the guard in `requestClosure` becomes a `rule` candidate with title `Only active members can request closure`, condition `member.state !== "ACTIVE"`, consequence `requestClosure throws Error: Only active members can request closure`, evidence `src/membership.js` lines 4–4, and a link to `code:src/membership.js#requestClosure`.
2. **Given** the fixture, **When** `reverse({ kinds: ["guard"] })` runs, **Then** the guard in `closeMembership` is skipped with reason `covered` and `by: ["RULE-0001"]`, because REQ-0001 is governed by RULE-0001 (LINK-0001) and implemented in `closeMembership` (LINK-0004).
3. **Given** the fixture, **When** `reverse({ kinds: ["guard"] })` runs, **Then** the two guards in `createTransaction` become two separate `rule` candidates with conditions `!ALLOWED_STATES.includes(member.state)` and `amount <= 0`.
4. **Given** a guard whose condition contains a string that `redactSecrets` masks, **When** the candidate is created, **Then** its `condition`, `statement` and key hold the masked text, never the secret.

### Edge Cases

- A file that fails to parse: the parser's diagnostic is kept; the file gives no candidates; the run continues.
- A route with a non-string path (`app.get(prefix + "/x")`) or a route-table entry without a string `path`: not detected.
- Two route entries with the same method and normalised path in one run: one candidate; the second is skipped with reason `duplicate-in-run`.
- An exported function in a test file: never a requirement candidate.
- A Python file: top-level `def` names not starting with `_` are exported; candidates from Python get confidence 0.3.
- A test title longer than 200 characters: the title is cut to 200; the key keeps the full title.
- An agent without `propose` permission: `PERMISSION_DENIED` before any read of source files.
- A file larger than `project.settings.scan.maxFileBytes`: not scanned (scanner rule), so no candidate and no evidence error.
- The store lock is held by another process: the 009 lock error, nothing written.
- A guard in a non-exported function, at module top level, in a test file, or in an anonymous function with no named enclosing symbol: not a candidate (data model §1).
- A guard with an `else` branch, or whose body does more than `throw`: not a guard.
- Two guards with the same condition text in one function: one candidate; the second is skipped with reason `duplicate-in-run`.
- A rejected candidate whose evidence lists no `code` or `test` evidence item: the rejection holds for good, because there is nothing to compare (data model §6.1).
- A rejected candidate whose code moved to another file: the rejection no longer applies, because its evidence names the old file.
- Whitespace-only edits inside the rejected lines count as a change.

## Requirements

### Functional Requirements

- **FR-001**: `reverse({ paths, kinds }, options)` MUST follow the 009 contract §2.2 order of work and return `{ result: { candidates, evidence, links, skipped }, writes, auditRecord }`.
- **FR-002**: Agents MUST need the `propose` permission. Human and system actors always pass.
- **FR-003**: Each candidate MUST be created with `status: "proposed"`, `source: "reverse-engineered"`, `createdBy` and `updatedBy` the system actor `{ id: "speccraft", kind: "system" }`, and a confidence from the table in [data-model.md](data-model.md) §5, all below 0.6.
- **FR-004**: Each candidate MUST reference at least one evidence item captured with `ctx.captureEvidence` (009 contract §8), so evidence has a path, line range and content hash, and identical evidence is reused.
- **FR-005**: The run MUST skip a code fact that the store already covers, that a candidate already proposes, or that a person rejected while its code is unchanged (FR-013), using the rules in data model §6, and MUST report each skip with its key, reason and the IDs that caused it.
- **FR-006**: A run that creates nothing MUST write nothing, including the audit log.
- **FR-007**: A run that creates anything MUST append exactly one audit record, operation `reverse.run`.
- **FR-008**: `paths` MUST be checked with `resolveInsideRoot`. `kinds` MUST be a non-empty subset of `route`, `function`, `test`, `guard`; the default is all four.
- **FR-009**: The run MUST be deterministic: same code and same store give the same candidate IDs, order and file bytes.
- **FR-010**: The run MUST NOT execute, import or require any scanned file. Code is read as text and parsed only.
- **FR-011**: Evidence excerpts MUST pass through `redactSecrets` (done inside `ctx.captureEvidence`).
- **FR-012** (A1): Each `if (…) throw` guard with no `else` inside an exported JS/TS function or method outside test files MUST become a `rule` candidate with `ruleKind: "validation"`, the guard's condition, a consequence naming the function and error, confidence 0.3, and an `implemented-in` link to the function (data model §4.5).
- **FR-013** (A1): A rejected candidate MUST block its key only while the code is unchanged: the current content hash of the fact's lines equals the `contentHash` of one of the rejected item's `code` or `test` evidence items for the same file, or the rejected item has no such evidence at all. When no rejected item blocks, the run MUST continue with the remaining skip rules, and a candidate it creates MUST list the rejected IDs in `rejectedBefore`. Rejected items MUST NOT be changed (data model §6.1).
- **FR-014** (A1): Guard text copied from code into `title`, `statement`, `condition`, `consequence` and the key MUST pass through `redactSecrets` first.

### Key Entities

- **Code facts**: routes, symbols, tests and guards returned by `CodeEvidenceProvider.scan`, each with the content hash of its lines.
- **Candidate draft**: the item and link a code fact would create, with its key.
- **Key**: `<type>|<path>#<symbol>`, the label key used by the brownfield set in spec 019. A rule key adds the condition: `rule|<path>#<symbol> if <condition>`.

## Success Criteria

- **SC-001**: AC-06 passes in `test/brownfield.test.js`.
- **SC-002**: On the 019 brownfield labelled set, candidate precision ≥ 0.70 and recall ≥ 0.60 (product scope §8). Reported only after a person marks the set reviewed.
- **SC-003**: A second run on unchanged code writes no file.
- **SC-004**: `reverse` on the 1k generated fixture (spec 019) completes in under 10 seconds on the CI runner.
- **SC-005** (A1): User Story 4 and User Story 2 scenarios 3–5 pass in `test/brownfield.test.js` and `test/reverse-engineer.test.js`.

SC-002 counts `rule` candidates too. Spec 019's labelled set must therefore label guards, using the rule key above, before SC-002 can be reported.

## Open points for the owner (A1)

These are choices made while writing the amendment. Each is recorded as an open plan decision.

1. Rule confidence is 0.3, the lowest in the table, because a guard says what the code rejects, not why.
2. Only guards in exported functions count, to match requirement candidates and keep noise down.
3. A guard counts as covered when a human-written rule is linked to its function directly, or through a requirement that is `implemented-in` the function and `governed-by` or `constrained-by` the rule. One such rule then covers every guard in that function.
4. "Code changed" means the hash of the fact's own lines changed, not the whole file's. Edits elsewhere in the file do not bring a rejected candidate back.
