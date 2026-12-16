# Feature Specification: Brownfield candidates with evidence

**Feature Branch**: `013-brownfield-candidates`
**Created**: 2026-11-27
**Status**: Implemented, 2026-12-16 (SC-002 and SC-004 not measured yet)
**Scope**: [product scope](../../docs/product-scope.md) §4 (feature table row 013), §6 (shared contracts), §8 (quality targets)
**Covers**: FR-011 (reverse engineering from code), FR-012 (evidence on every candidate); acceptance criterion AC-06
**Depends on**: [spec 008](../008-spec-store/spec.md) (store, item schema, fixture), [spec 009](../009-item-lifecycle/spec.md) (service, `ctx.captureEvidence`, permissions), [spec 010](../010-cli/spec.md) (the `reverse` command row)

## Summary

`speccraft reverse` reads an existing codebase and proposes spec items a person can review. Each HTTP route becomes an `api` candidate. Each exported function becomes a `requirement` candidate. Each test becomes a `test-spec` candidate. Every candidate is `proposed`, has source `reverse-engineered`, has a confidence below 0.6, and carries at least one evidence record with a path, a line range and a content hash.

The run never creates a candidate for code that the spec already covers, and never brings back a candidate a person rejected. A second run on unchanged code writes nothing.

New code: `src/evidence-provider.js` (the `CodeEvidenceProvider` port from decision D-06, and `BabelEvidenceProvider`), `src/reverse-engineer.js` (pure mapping from code facts to candidate drafts), and the `reverse` service method. Small parser changes add `endLine` to symbols and tests, set `exported` correctly, and detect route tables. Exact rules are in [data-model.md](data-model.md).

The current `reconstructCandidates` in `src/platform-services.js` stays until spec 011 removes `/api/reconstruct`. This spec does not touch it.

Out of scope for v1: `rule` candidates from `if … throw` guards (spec 014 reads guards for its contradiction check), Python routes (Flask, FastAPI), entity and workflow candidates, and any LLM pass.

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

A reviewer rejects a candidate that is not a real requirement. Later someone runs `reverse` again. The rejected candidate does not come back, and nothing already proposed is duplicated.

**Independent Test**: Run `reverse({})` twice. The second run returns `candidates: []`, `writes: []`, `auditRecord: null`, and one `exists` skip per first-run candidate. Reject one requirement candidate as a human and run again; its key is skipped with reason `rejected-before`.

**Acceptance Scenarios**:

1. **Given** a completed run, **When** `reverse({})` runs again with no code change, **Then** no file under `.spec/` changes (compare `snapshotSpec` before and after).
2. **Given** a rejected `reverse-engineered` requirement linked to `code:src/membership.js#reopenMembership`, **When** `reverse({})` runs, **Then** `reopenMembership` is skipped with reason `rejected-before` and `by` holds that requirement ID.

### User Story 3 - Limit a run (Priority: P2)

A developer wants candidates for one folder, or only routes.

**Independent Test**: `reverse({ paths: ["src/routes.js"], kinds: ["route"] })` returns only `api` candidates and only from `src/routes.js`.

**Acceptance Scenarios**:

1. **Given** `paths: ["../outside"]`, **When** `reverse` runs, **Then** it throws `PATH_OUTSIDE_ROOT` and writes nothing.
2. **Given** `kinds: ["class"]`, **When** `reverse` runs, **Then** it throws `VALIDATION_FAILED`, rule `enum`, path `kinds[0]`.
3. **Given** `options.dryRun: true`, **When** `reverse({})` runs, **Then** `result` lists the candidates it would create, `writes` lists the files, `auditRecord` is `null`, and `.spec/` is unchanged.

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

## Requirements

### Functional Requirements

- **FR-001**: `reverse({ paths, kinds }, options)` MUST follow the 009 contract §2.2 order of work and return `{ result: { candidates, evidence, links, skipped }, writes, auditRecord }`.
- **FR-002**: Agents MUST need the `propose` permission. Human and system actors always pass.
- **FR-003**: Each candidate MUST be created with `status: "proposed"`, `source: "reverse-engineered"`, `createdBy` and `updatedBy` the system actor `{ id: "speccraft", kind: "system" }`, and a confidence from the table in [data-model.md](data-model.md) §5, all below 0.6.
- **FR-004**: Each candidate MUST reference at least one evidence item captured with `ctx.captureEvidence` (009 contract §8), so evidence has a path, line range and content hash, and identical evidence is reused.
- **FR-005**: The run MUST skip a code fact that the store already covers, that a candidate already proposes, or that a person rejected, using the rules in data model §6, and MUST report each skip with its key, reason and the IDs that caused it.
- **FR-006**: A run that creates nothing MUST write nothing, including the audit log.
- **FR-007**: A run that creates anything MUST append exactly one audit record, operation `reverse.run`.
- **FR-008**: `paths` MUST be checked with `resolveInsideRoot`. `kinds` MUST be a non-empty subset of `route`, `function`, `test`.
- **FR-009**: The run MUST be deterministic: same code and same store give the same candidate IDs, order and file bytes.
- **FR-010**: The run MUST NOT execute, import or require any scanned file. Code is read as text and parsed only.
- **FR-011**: Evidence excerpts MUST pass through `redactSecrets` (done inside `ctx.captureEvidence`).

### Key Entities

- **Code facts**: routes, symbols and tests returned by `CodeEvidenceProvider.scan`.
- **Candidate draft**: the item and link a code fact would create, with its key.
- **Key**: `<type>|<path>#<symbol>`, the label key used by the brownfield set in spec 019.

## Success Criteria

- **SC-001**: AC-06 passes in `test/brownfield.test.js`.
- **SC-002**: On the 019 brownfield labelled set, candidate precision ≥ 0.70 and recall ≥ 0.60 (product scope §8). Reported only after a person marks the set reviewed.
- **SC-003**: A second run on unchanged code writes no file.
- **SC-004**: `reverse` on the 1k generated fixture (spec 019) completes in under 10 seconds on the CI runner.
