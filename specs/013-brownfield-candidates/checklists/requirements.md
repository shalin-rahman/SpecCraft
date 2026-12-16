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
- [ ] SC-004 timing (T011) waits for the spec 019 1k generated fixture. Still open 2026-12-16. A provisional run on a throwaway approximation of that fixture (1,000 source files plus tests, no seeded requirements; Windows 10 dev machine, not the CI runner) on 2026-12-16 gave 3,300 candidates: dry run 9.3 s, first run 33.9 s, second run 3.5 s. The first run misses the 10 s limit on that machine. With the real 019 T012 fixture (seed 42), same machine and date: 3,175 candidates, dry run 35.3 s, first run 62.4 s, second run 3.8 s.
- [x] Owner signed off plan decisions 3, 4, 5 and 7 on 2026-12-16, changing 3 (add guard → `rule`) and 7 (a rejection ends when the code changes). These became amendment A1.

## Amendment A1 (2026-12-16)

- [x] Guard detection, the `rule` mapping, the guard skip rules and §6.1 have exact rules (data model §1.1, §4.5, §6, §6.1).
- [x] The A1 fixture result is worked out by hand: 10 candidates, 9 links, 10 evidence items, 3 skips, 30 writes; 9, 8, 9, 4 and 27 after spec 014's LINK-0006 (tasks "Fixture result with A1").
- [x] FR-012 maps to T014, T016 and T018 "guard candidates"; FR-013 to T017 and T018 "rejected comes back after edit" and "rejection survives a move"; FR-014 to T016 "secret in condition" and T018 "guard secret never stored"; SC-005 to T018.
- [x] No item field is added (decision 6 holds): §6.1 reuses the rejected candidate's evidence `contentHash`, and one helper (`lineRangeHash`) computes it for both the provider and `captureEvidence`.
- [x] Every consumer of `kinds` or the result is named: the service validation, CLI `--kinds` (passes the list through unchanged), `src/cli-format.js`, `test/helpers/reverse-fixture.js`, the 010 and 011 contracts, and two docs (T018, T019).
- [x] Owner confirms plan decisions 14–17 (rule confidence 0.3, exported functions only, covered rule for guards, line-range hash). Implemented as written, then confirmed by the owner on 2026-12-16.
- [x] T014–T020 implemented and `npm test` passes (542 tests, 2026-12-16).
- [x] Data model §6 rule 4 for functions ignores rejected candidates and reverse-engineered rules, found during implementation; test "reverse rule candidates do not cover a function".
- [ ] Spec 019's labelled set labels guards with the `rule|<path>#<symbol> if <condition>` key before SC-002 is reported.
