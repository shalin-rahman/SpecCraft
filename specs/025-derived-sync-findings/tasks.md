# Tasks: Sync findings as derived state

**Input**: [spec.md](spec.md)
**Status**: Waiting for the owner's answers to the two Clarifications in spec.md. Write plan.md after that; the tasks below are the expected outline.

- [ ] T001 Owner answers Clarification 1 (finding IDs) and 2 (shared CI). Record them as decisions in `docs/product-scope.md`.
- [ ] T002 Write plan.md: cache file format, ID scheme, the merge in `listFindings`, the suppression rule, migration, and the consumers to change (`src/findings.js`, `src/spec-service.js` `sync`/`listFindings`/`resolveFinding`/`getItem`/`buildContext`, `src/mcp-tools.js`, `src/http-routes.js`, spec 008 ID pattern if Clarification 1 takes the recommendation).
- [ ] T003 Implement FR-001 to FR-007 with tests for User Stories 1 to 3.
- [ ] T004 Update specs 012 and 014 data models, product scope §6.1, `docs/user-guide.md`.
- [ ] T005 Run `npm test` and `npm run bench -- --scale 10000`; record the numbers here and in spec 019 T014.
