# Specification Quality Checklist: Spec-vs-code comparison

**Purpose**: Check the spec is complete and consistent before implementation
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Each class has an exact rule and a fixed decision order
- [x] The clause-matching method, threshold and term steps are written out
- [x] Both contradiction heuristics are named with their confidence
- [x] Cache shape, sync result and audit record are given as JSON
- [x] Error codes come from product scope §6.8 (`VALIDATION_FAILED`, `STORE_CORRUPT`)
- [x] Each task names its tests
- [x] AC-07 fixture outcomes are stated in spec, data-model and tasks

## Analysis

- [x] H1 gives the class only to the link's `from` item, so REQ-0001 stays `partial` (AC-07 needs both)
- [x] Proposed links never cover a requirement
- [x] `verify` writes no audit record or findings
- [x] Spec 008 defines the content-hash steps and the store revision (008 data model §9.2 and §9.1; `store.revision()`)
- [x] Spec 012 confirms the finding writer name and the fingerprint field (`recordFindings`, `fingerprintKey`; data model "Findings")
- [x] Spec 013 adds `endLine`, route tables and `exported` (013 data model §1 and §2); 014 has no parser task
- [x] Fixture extension matches the 008 fixture: no reused IDs, valid code refs, `expected.json` updated (tasks T001)
- [x] Owner confirms plan decisions 3 (H1 to a `code:` ref) and 9 (fixture extension) *(confirmed 2026-12-18)*
- [ ] Labelled sets reviewed by a person before the SC-003 numbers are reported
- [ ] `req-to-impl` and `req-to-test` labelled sets drafted (tasks T014): open 2026-12-16, because spec 019's set format and scorer are not built
- [x] Implemented 2026-12-16: AC-07 outcomes, SC-002, SC-004 and SC-005 pass in `npm test` (610 of 610)
