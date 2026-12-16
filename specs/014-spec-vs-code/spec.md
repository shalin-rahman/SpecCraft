# Feature Specification: Spec-vs-code comparison

**Feature Branch**: `014-spec-vs-code`
**Created**: 2026-11-27
**Status**: Implemented, 2026-12-16. Plan decisions 3 and 9 still need the owner's confirmation; T013 (MCP, waits for 011) and T014 (labelled sets, wait for 019) are open
**Scope**: [product scope](../../docs/product-scope.md) capability 014; covers FR-013, FR-014 and FR-022 of the Product Specification; proves AC-07.

## Summary

`speccraft sync` and `speccraft verify` compare the approved spec in `.spec/` with the code. Each approved requirement gets one class: `covered`, `partial`, `missing`, `contradiction`, `stale` or `unverifiable`. Exported code that no link or evidence mentions is listed as `undocumented`. The result is written to `.spec/.cache/verification.json` and, for `sync`, recorded as findings and one audit record. `verify` exits 10 when a finding reaches the `--fail-on` severity, so CI can fail a build.

Every rule here is deterministic. No LLM is used. Results are evidence for a human, not approved knowledge.

## User Scenarios & Testing

### User Story 1 - See which requirements the code does not meet (Priority: P1)

A tech lead runs `speccraft sync` and sees, for each approved requirement, whether the code covers it, covers part of it, does not implement it, contradicts it, or has moved since it was linked.

**Independent Test**: Run `sync` on a copy of the fixture. `REQ-0001` is `partial` because `closeMembership` checks the balance but not the officer approval. `REQ-0002` is `missing`. `REQ-0004` (imported from REQ-121) is a `contradiction` with `REQ-0001`, and `REQ-0003` is a `contradiction` with `src/transactions.js#createTransaction`.

### User Story 2 - Find code nobody documented (Priority: P1)

A reviewer sees exported functions, classes and routes that no requirement, link or evidence mentions.

**Independent Test**: Run `sync` on the fixture. The undocumented entries are exactly `reopenMembership`, `requestClosure` and the reopen and transactions routes (`expected.json` `sync.undocumented`).

### User Story 3 - Fail CI when the spec and code disagree (Priority: P1)

A CI job runs `speccraft verify --fail-on high`. It exits 10 when a `high` finding exists and 0 otherwise.

**Independent Test**: On the fixture, `verify --fail-on high` exits 10 (the `missing` and `contradiction` results are `high`). After an `officerApproval` check is added to `closeMembership`, `LINK-0005` and `LINK-0006` are rejected, and `REQ-0002`, `REQ-0003` and `REQ-0004` are deprecated, it exits 0 (tasks T012).

### User Story 4 - Know when a link has gone stale (Priority: P2)

When code that an approved link points at changes or disappears, the requirement is `stale` until a human re-confirms the link.

**Independent Test**: Edit the body of `closeMembership` in a fixture copy. `REQ-0001` becomes `stale` and the result names `EVD-0003` and its old and new hashes.

## Requirements

- **FR-001**: `sync` and `verify` MUST classify every item with `type: requirement` and `status: approved` into exactly one class, using the decision order in [data-model.md](data-model.md) section "Classification rules".
- **FR-002**: Classification MUST use only approved links for implementation and test evidence. Proposed links MAY appear as `candidates` in the result but MUST NOT make a requirement `covered` or `partial`.
- **FR-003**: Clause matching for `partial` MUST use the term-matching method in data-model section "Clause matching". It MUST be deterministic for the same input.
- **FR-004**: `contradiction` MUST fire on heuristic H1 (a `contradicts` link with status `proposed` or `approved` between two approved requirements or rules; the link's `from` item gets the class, the `to` item keeps its coverage class and lists the contradiction) or heuristic H2 (an inverted guard in implementing code). Each contradiction names the heuristic, the evidence and a confidence.
- **FR-005**: `stale` MUST fire when a code or test evidence `contentHash` differs from the current text, or when an approved link's `code:` endpoint no longer exists in the code graph.
- **FR-006**: Undocumented entries MUST be exported symbols (kind `function`, `class` or `method` of an exported class) and routes in non-test files that no link endpoint, parent class, file-level link or evidence locator covers.
- **FR-007**: `sync` MUST write `.spec/.cache/verification.json`, record findings through `recordFindings` from `src/findings.js` (spec 012), and append exactly one audit record with `operation: "sync"`. `verify` MUST write only the cache and MUST NOT append audit records or findings.
- **FR-008**: `verify({ failOn })` MUST report `failed: true` when any result has severity at or above `failOn`. The CLI MUST exit 10 in that case.
- **FR-009**: Both commands MUST run with no network and no LLM provider.
- **FR-010**: Every text excerpt in the report MUST pass through `redactSecrets` before it is stored or printed.
- **FR-011**: `sync` MUST accept `{ dryRun, idempotencyKey }` and return `{ result, writes, auditRecord }` as in product scope §6.6, where the service layer is defined.
- **FR-012**: `src/spec-graph.js` MUST convert store items, links and the code graph into one knowledge graph with the mapping in data-model section "Spec graph", so specs 015 and 016 use the same conversion.

## Edge Cases

- No approved requirements: the report has an empty `requirements` list and `verify` exits 0.
- A link endpoint `code:...` names a file outside the scan (ignored folder or over the size cap): the endpoint counts as missing and the requirement is `stale` with reason `endpoint-missing`.
- The scan hit `settings.scan.maxFiles`: the report sets `scan.truncated: true` and every `missing` and `undocumented` result carries `uncertain: true`.
- A requirement has no acceptance criteria and no linked rule: it has no clauses. With implementation and a test link it is `covered`; with no implementation link it is `unverifiable`.
- Two approved links of the same type between the same pair: the lower `LINK` ID is used and a diagnostic is added.
- A Python file: symbols come from the lexical extractor. Results that rest only on Python evidence carry `confidence` at most 0.6.
- A file in another language: no symbols, so it never produces an undocumented entry.
- The cache file is unreadable: it is replaced. This never fails the command.

## Success Criteria

- **SC-001**: On the fixture, `sync` returns `REQ-0001: partial` (with REQ-0004 in its `contradictions`), `REQ-0002: missing`, `REQ-0003: contradiction`, `REQ-0004: contradiction`, and the four undocumented entries in `expected.json` (AC-07).
- **SC-002**: The fixture produces at least one each of `missing`, `partial`, `contradiction` and an undocumented entry.
- **SC-003**: Spec 019 reports link precision and recall on the `req-to-impl` and `req-to-test` labelled sets. The goal is 0.80 for both. They are not release gates: product scope §8 (the quality targets table) has no target for them.
- **SC-004**: Two runs on the same input produce byte-identical `verification.json` apart from `generatedAt`.
- **SC-005**: `verify --fail-on high` exits 10 on the fixture and 0 on the fixed fixture.

## Assumptions

- Spec 008 (store), spec 009 (service and lifecycle) and spec 013 (`src/evidence-provider.js`) exist when this is built.
- Incremental scanning is added later by spec 016. This spec scans the whole repository on each run.
- Spec 012 owns the finding item format and lifecycle. This spec supplies the categories listed in data-model section "Findings".
