# Specification Quality Checklist: Item lifecycle and service layer

**Purpose**: Check that the service spec is complete enough to implement without exploring the code, and that it matches the product scope.  
**Created**: 2026-11-27  
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Every service method has a signature, result shape, check order and error codes in [contracts/service.md](../contracts/service.md).
- [x] Every method has its permission and human-only rule in the contract §2.4 table.
- [x] Every mutation names its audit `operation` from the 008 data model §6 enum.
- [x] Error codes match product scope §6.8, the shared error table.
- [x] Reused code is named with its file and lines: `SECRET_LITERAL_PATTERN` (`src/security-review.js` line 7), the path check (`src/platform-http.js` lines 102–115), `KNOWLEDGE_RELATIONSHIP_TYPES`.
- [x] Each task names its test file, test name and assertion.
- [x] Methods owned by specs 012–017 are listed with signature and owner, with "owner spec's contract wins".
- [x] Implementation done and `npm test` passes (2026-12-16: 255 of 255 on Node 26.15.0).

## Analysis

- [x] AC-12 and AC-13 map to named tests in `test/lifecycle.test.js`; AC-10 (service part) maps to "one audit record per mutation".
- [x] `spec-model.js` and `knowledge-graph.js` stay unchanged; `security-review.js` changes only its import.
- [x] No new npm dependency.
- [x] Decision recorded: reject and deprecate are human-only with `HUMAN_APPROVAL_REQUIRED` (plan decision 3). Product scope §6.4 names only approve.
- [x] Decision recorded: a human may approve their own item (plan decision 4).
- [x] Decision recorded: human-captured evidence starts `approved` to avoid a loop (plan decision 5).
- [x] Deviation recorded: `can(actor, permission, config)` takes a third argument; product scope §6.5 names `can(actor, permission)` (plan decision 8).
- [x] Gap recorded: change set apply is not a multi-file transaction; `doctor` detects a partial apply (plan decision 9).
