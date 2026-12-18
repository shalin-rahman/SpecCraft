# Feature Specification: Spec review engine and findings

**Feature Branch**: `012-spec-review-findings`
**Created**: 2026-11-27
**Status**: Implemented, 2026-12-16
**Scope**: [product scope](../../docs/product-scope.md) §4 (feature table row 012), §6.8 (error codes), §8 (quality targets), §9 (LLM output rules)
**Covers**: FR-003 (questions for gaps, through findings), FR-005 (conflict detection), FR-006 (completeness), FR-007 (spec review), FR-008 (quality scores per dimension); acceptance criterion AC-05
**Depends on**: [spec 008](../008-spec-store/spec.md) (store, finding schema §3.12), [spec 009](../009-item-lifecycle/spec.md) (service, permissions, evidence capture)

## Summary

Add a deterministic review engine that checks stored items and Markdown requirement documents for vague terms, missing dimensions, contradictions, duplicates and stale references. Each problem becomes a `FIND` item with a category, severity, targets, evidence and a suggested fix. Repeat runs update the same finding by fingerprint, reopen fixed ones that come back, and close ones that are gone. Humans resolve findings with a reason. An optional LLM pass adds low-confidence findings through the existing provider router.

New code: `src/review-engine.js` (detectors and scores, pure), `src/findings.js` (fingerprint and the finding writer shared with spec 014), and three service methods: `reviewSpec`, `listFindings`, `resolveFinding`. Exact rules are in [data-model.md](data-model.md).

The existing `analyzeRequirement` in `src/spec-model.js` stays as it is, because `compileContext` uses it.

## User Scenarios & Testing

### User Story 1 - Review a requirements document (Priority: P1)

A product owner runs `speccraft review docs/requirements.md` on a document written before SpecCraft was used. They get a list of findings they can act on.

**Independent Test** (AC-05): On the fixture, `reviewSpec({ paths: ["docs/requirements.md"] })` records findings that include: `review.vague-term` on `doc:docs/requirements.md#REQ-130`, `review.missing-actor` on `#REQ-140`, `review.missing-acceptance-criteria` on `#REQ-140`, and one `review.contradiction` whose targets are `#REQ-104` and `#REQ-121`. Each finding has a category, severity, at least one target, at least one evidence ID of kind `doc`, and a non-empty `suggestedFix`.

### User Story 2 - Repeat runs do not pile up (Priority: P1)

A developer runs review twice. The second run creates nothing new. They fix REQ-140 in the document and run again; the two REQ-140 findings close by themselves.

**Independent Test**: A second identical run returns `counts.created: 0`, `counts.unchanged` equal to the first run's `created`, and `writes: []`. After adding an actor and a `Given/When/Then` line to the REQ-140 section, the next run returns `counts.autoResolved: 2`, and both findings have `state: "resolved"`, `resolution: "fixed"`.

### User Story 3 - Resolve a finding (Priority: P1)

A tech lead decides a vague-term finding is acceptable and resolves it as `accepted-risk` with a reason. The next run does not reopen it.

**Independent Test**: A human `resolveFinding(id, { resolution: "accepted-risk", rationale: "Marketing text" })` sets `state: "resolved"`. The next run counts it in `counts.suppressed` and leaves it resolved. An agent gets `HUMAN_APPROVAL_REQUIRED` for every resolution, `fixed` included (D-38, 2026-12-18).

### User Story 4 - Review stored items (Priority: P2)

A reviewer runs `speccraft review` with no paths. Stored items are checked for missing acceptance criteria, error cases, workflow dead ends, API errors and authorization, entity identifiers, duplicates and stale references. Each item gets four scores.

**Independent Test**: On the stored fixture, `reviewSpec({})` returns a `scores` entry for each reviewed item with `clarity`, `completeness`, `consistency` and `traceability` between 0 and 1.

### User Story 5 - Gate in CI (Priority: P2)

CI runs `speccraft validate`. It fails when a finding at or above `high` is detected, and writes nothing.

**Independent Test**: `reviewSpec({}, { dryRun: true })` returns findings with would-be IDs, `writes` listing the files a real run would write, `auditRecord: null`, and no file changes.

### User Story 6 - Optional LLM review (Priority: P3)

A team with a configured provider runs `speccraft review --llm`. Extra findings appear, marked as inferred and low confidence.

**Independent Test**: With an injected `fetchImpl` returning a fixed JSON array, `reviewSpec({ ids: ["REQ-0001"], llm: true })` records findings with detector `llm.<category>`, `source: "inferred"`, `confidence` ≤ 0.6 and severity ≤ `medium`. The prompt sent to `fetchImpl` has secrets replaced by `redactSecrets`. With no provider configured, it fails with `PROVIDER_UNAVAILABLE` and writes nothing.

### Edge Cases

- A document with no `## <ID> <title>` headings: no findings for it, diagnostic `no-requirements-found`.
- A path outside the root: `PATH_OUTSIDE_ROOT`. A missing path: `NOT_FOUND`. A file over `settings.scan.maxFileBytes`: `PAYLOAD_TOO_LARGE`.
- An unknown ID in `ids`: `NOT_FOUND`, nothing written.
- An empty store and no paths: `findings: []`, `writes: []`, `auditRecord: null`.
- A finding target item is later deleted or rejected: the finding stays; `stale-reference` covers the reference, not the finding.
- Two runs with the same `idempotencyKey`: the second returns the stored response (009 §2.6).
- `createItem({ type: "finding" })`, `updateItem("FIND-…")`, `transition("FIND-…")`: `VALIDATION_FAILED`. Findings change only through review, sync and `resolveFinding`.

## Requirements

### Detection

- **FR-012-01**: The engine MUST run the detectors in [data-model.md](data-model.md) §2 with the stated inputs, thresholds, categories and severities. All detectors are deterministic and make no network call.
- **FR-012-02**: Doc review MUST parse requirement sections as data model §1 says and use `doc:` targets.
- **FR-012-03**: Each finding MUST have a category from data model §3, a severity, 1–20 targets, a detector ID, a `statement` (the message), and a `suggestedFix`. Doc findings MUST carry a `doc` evidence record for the section.

### Finding lifecycle

- **FR-012-04**: The fingerprint MUST be computed as data model §4.1 says. A run MUST NOT create a second finding with the fingerprint of an existing one.
- **FR-012-05**: A repeat run MUST update, reopen, suppress or auto-resolve existing findings by the rules in data model §4.3.
- **FR-012-06**: `resolveFinding` MUST follow data model §6: every resolution (`fixed`, `accepted-risk`, `false-positive`) needs a human actor (D-38, 2026-12-18); a rationale is always required. Review runs still auto-resolve findings as `fixed` (FR-012-05).
- **FR-012-07**: Findings MUST NOT be created or changed through `createItem`, `updateItem` or `transition`.

### Results and scores

- **FR-012-08**: `reviewSpec` MUST return `ReviewRunResult` (data model §5) and support `dryRun` and `idempotencyKey` (009 §2.1).
- **FR-012-09**: Scores MUST be per target and per dimension (data model §5.2). No single overall score is returned.
- **FR-012-10**: `listFindings` MUST filter and page as data model §7 says.

### LLM

- **FR-012-11**: The LLM pass MUST run only when `llm: true`, MUST redact all text before sending, and MUST store its findings as `source: "inferred"`, `confidence` ≤ 0.6, severity ≤ `medium` (data model §8).
- **FR-012-12**: With `llm: false` the run MUST make no network call (AC-11).

### Audit

- **FR-012-13**: A run that writes MUST append one `review.run` audit record with `target: "*"` and `details: { created, updated }` (ID lists). A run that writes nothing appends none. `resolveFinding` appends `finding.resolve`.

## Success Criteria

- **SC-012-01**: AC-05 passes. `test/review-engine.test.js` checks the four finding kinds (T005). `test/review-service.test.js` checks that each stored finding has a `doc` evidence item (T009, `AC-05 review of requirements doc`).
- **SC-012-02**: Finding precision over the spec 019 ambiguity, incompleteness and contradiction sets is ≥ 0.80 (product scope §8; measured by spec 019, not by this spec's tests).
- **SC-012-03**: Reviewing 1,000 stored items finishes in under 5 seconds on the CI runner (duplicate and contradiction checks are pairwise; data model §2.4 bounds them).

## Out of scope

- Editing items to fix findings. Fixes are human work, or change sets.
- Semantic similarity with embeddings. Duplicate and contradiction checks are word-based in v1.
- Review of non-Markdown documents (Word, PDF).
- Reopening a resolved finding by hand. A new run reopens `fixed` findings when they come back.
