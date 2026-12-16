# Specification Quality Checklist: Brownfield candidates with evidence

**Purpose**: Check that the brownfield spec is complete enough to implement without exploring the code, and that it matches the product scope.
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Parser changes (`endLine`, route tables, `handler`, exported `isTestFile`) have exact rules (data model §1).
- [x] The `CodeFacts` shape, path filter, `exported` rules and order are written out (data model §2).
- [x] Input limits and error codes for `paths` and `kinds` are listed (data model §3 and §9).
- [x] Each mapping (route, function, test) gives every item field, the evidence input, the link and the key (data model §4).
- [x] Confidence values are fixed and all below 0.6 (data model §5).
- [x] Skip rules have a fixed order and say which IDs go in `by` (data model §6).
- [x] Result, `writes` order and audit record have exact shapes (data model §7 and §8).
- [x] Reused code is named with its module (plan "Reused code").
- [x] Each task names its test file, test name and assertion.
- [x] Implementation done and `npm test` passes (500 tests, 2026-12-16).

## Analysis

- [x] AC-06 maps to `test/brownfield.test.js` "AC-06 candidates with evidence" (T008).
- [x] The fixture result is worked out by hand: 6 candidates, 5 links, 6 evidence items, 2 `covered` skips, 18 writes (tasks "Fixture result"). Line numbers match the fixture files in the 008 tasks (fixture section).
- [x] FR-001 to FR-011 each map to a task: FR-001 and FR-007 to T008 "audit record"; FR-002 to "agent needs propose"; FR-003 and FR-004 to "AC-06" and "evidence lines"; FR-005 to T007 skip tests and T008 "rejected stays rejected"; FR-006 to "second run writes nothing"; FR-008 to "path outside root" and "bad kinds"; FR-009 to "deterministic" and "dry run"; FR-010 to T005 "does not execute code"; FR-011 through `ctx.captureEvidence` (009 contract §8, evidence capture).
- [x] Audit operation `reverse.run` is already in the 008 data model §6 enum (audit record fields).
- [x] The 010 CLI contract has the `reverse [paths…]` row with `--kinds`; the 011 HTTP contract `/api/reverse` takes `{ paths, kinds }`; the 011 MCP contract keeps `reverse` off MCP.
- [x] The key format `<type>|<path>#<symbol>` matches the spec 019 brownfield label keys.
- [x] No item schema change; specs 008 and 010 stay as written.
- [x] No new npm dependency.
- [x] Open choices recorded in plan "Decisions" 3–12.
- [ ] SC-004 timing (T011) waits for the spec 019 1k generated fixture. Still open 2026-12-16.
- [ ] Owner confirms plan decisions 3 (three candidate kinds), 4 (confidence values), 5 (system actor creates candidates) and 7 (a rejection blocks the key for good).
