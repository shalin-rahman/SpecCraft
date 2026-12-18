# Tasks: Limit impact fan-out

**Input**: [spec.md](spec.md), [plan.md](plan.md)
**Status**: Built 2026-12-18. SC-002 met. SC-001 not met: precision 0.59 against 0.70 on the draft labels, which disagree on depth (see T006). Waiting for the label review, spec 019 T018.

- [x] T001 `traverseKnowledgeGraph` option `expand` (FR-001, plan 1). Test `expand false reports the node but does not walk past it`.
- [x] T002 Impact predicate and hub types (FR-002, FR-006, plan 2). `trace` is unchanged.
- [x] T003 Walk `imports` edges that touch a start node, one level (FR-003, plan 2).
  - First built by adding importers to `startNodesForPaths`. Reverted the same day: start nodes are left out of the report, so the importing test file dropped out of `tests`, and requirements reached through an importer showed distance 1 with a path that did not begin at the changed file.
- [x] T004 Tests for the three User Story 1 scenarios in `test/impact.test.js` on the library fixture.
  - Existing membership-app tests updated: `impact --paths src/membership.js` no longer lists REQ-0003, which came in only through `src/routes.js` importing both `src/membership.js` and `src/transactions.js`. Summary is now 5 items, 1 direct, 4 indirect. REQ-0004 is reached by the path LINK-0004, LINK-0005.
- [x] T005 `change-impact` adapter scores rows with at most two stored-link steps (FR-005, plan 3); spec 019 data model note added.
- [x] T007 Spec 016 FR-002 and FR-004 amended, each pointing at this spec and D-39.
- [ ] T006 Run `npm test` and `npm run bench:quality -- --set change-impact`. Record precision and recall here and in spec 019 tasks.md T017. Update `docs/user-guide.md` where it describes how far impact reaches.
  - 2026-12-18: `npm test` 935/935 pass. Change-impact: precision 0.59 (was 0.40), recall 0.85 (was 0.85). Recorded in spec 019 T017. User guide updated.
  - Scored at one link hop instead: precision 0.92, recall 0.61. Neither cutoff passes both gates, because the draft labels mean different depths. imp-009 (`src/loans.js`) expects the rules, workflow and APIs two hops out. imp-014 (`test/loans.test.js`, which tests that file), imp-011 (`src/dates.js`) and every item-ID case expect direct neighbours only.
  - The labels were not changed to pass the gate. Left open until the label review (spec 019 T018) settles the depth; then rerun.
  - 2026-12-18: the owner chose "direct plus one hop" (D-57), so the adapter stays as built and the labels change in T018.
