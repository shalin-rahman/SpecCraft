# Tasks: Suggested code in context packages

**Input**: [spec.md](spec.md), [plan.md](plan.md)
**Status**: Built 2026-12-18. SC-001 and SC-002 met on the draft labels.

- [x] T001 Extract `suggestImplementation` in `src/spec-vs-code.js` (FR-002, plan 1). Existing sync tests keep passing unchanged.
  - Also exported `implementationEnd(link, requirementId)` and `candidateSymbols(symbols)`, so the compiler applies the same link and symbol rules as `sync`.
- [x] T002 Pass exported symbols from `buildContext` to the compiler (plan 2).
- [x] T003 `suggested` section in `src/context-compiler.js` (FR-001, FR-003 to FR-005, plan 3).
- [x] T004 Tests: the four User Story 1 scenarios, and `sync candidates and context suggestions agree`.
  - In `test/context-compiler.test.js` on the library fixture; the agreement check is part of `suggested context is deterministic and agrees with sync candidates`. The library fixture helper moved to `test/helpers/library-fixture.js`, shared with `test/impact.test.js`. The tight-budget test uses a long `task` so the smallest budget leaves no room: at budget 200 REQ-0005 alone fits with its suggestion as a reference line.
- [x] T005 Update spec 015 data model and `docs/user-guide.md` (FR-006, plan 5).
- [x] T006 Run `npm test` and `npm run bench:quality -- --set context-relevance`. Record relevance and false inclusion here and in spec 019 tasks.md T017.
  - 2026-12-18: `npm test` 948/948 pass. Context relevance 0.86 (was 0.78), false inclusion 0.09 (was 0.10). Both pass. ctx-009 still misses `suspendMember` for REQ-0009 "Suspend members with high fines": only "suspend" of four title words matches (no stemming, so "members" is not "member"), under the 0.6 threshold. That is the title-matching limit listed under Out of scope.
