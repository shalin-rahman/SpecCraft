# Specification Quality Checklist: Spec review engine and findings

**Purpose**: Check that the review spec is complete enough to implement without exploring the code, and that it matches the product scope.
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Every detector has its inputs, word lists, threshold, category, severity, message and fix (data model §2).
- [x] Doc parsing is written as numbered steps with the fixture line numbers (data model §1).
- [x] The fingerprint formula and the repeat-run table cover create, update, unchanged, reopen, suppress and auto-resolve (data model §4).
- [x] `ReviewRunResult`, scores, `listFindings` and `resolveFinding` have exact shapes, filters and check order (data model §5–§7).
- [x] The LLM pass names the config source, prompt, reply parsing, caps and failure codes (data model §8).
- [x] Reused code is named with its module (plan "Reused code").
- [x] Each task names its test file, test name and assertion.
- [x] Implementation done and `npm test` passes (433 tests, 2026-12-16).

## Analysis

- [x] AC-05 maps to `test/review-engine.test.js` (pure drafts, T005) and `test/review-service.test.js` (stored findings with evidence, T009).
- [x] The fixture result is worked out by hand: 8 findings (data model §5.1). The 008 `expected.json` review block is updated to list all four requirements under `missingAcceptanceCriteria`.
- [x] FR-003, FR-005, FR-006, FR-007, FR-008 from the product spec map to FR-012-01 to FR-012-13.
- [x] Categories match the spec 019 label keys and the spec 014 sync categories (data model §3).
- [x] Spec 014 uses `recordFindings` from `src/findings.js`; spec 014 data model updated to the draft shape.
- [x] Specs 011, 015 and 018 use `state` (not `status`) and the resolutions `fixed`, `accepted-risk`, `false-positive`.
- [x] Audit operations `review.run` and `finding.resolve` are already in the 008 data model §6 enum.
- [x] No new npm dependency.
- [x] Open choices recorded in plan "Decisions" 3–15.
- [x] Owner confirms plan decisions 4 (doc targets), 5 and 6 (auto-resolve and reopen), and 13 (who may resolve). *2026-12-18: 4, 5 and 6 confirmed as built; 13 changed to human-only resolution (D-38).*
