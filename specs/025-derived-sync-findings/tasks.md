# Tasks: Sync findings as derived state

**Input**: [spec.md](spec.md)
**Status**: Clarifications answered 2026-12-18. Next: plan.md (T002). The tasks below are the expected outline.

- [x] T001 Owner answers Clarification 1 (finding IDs) and 2 (shared CI). Record them as decisions in `docs/product-scope.md`.
  - 2026-12-18: fingerprint IDs (D-52) and no committed summary (D-53).
- [ ] T002 Write plan.md: cache file format, ID scheme, the merge in `listFindings`, the suppression rule, migration, and the consumers to change (`src/findings.js`, `src/spec-service.js` `sync`/`listFindings`/`resolveFinding`/`getItem`/`buildContext`, `src/mcp-tools.js`, `src/http-routes.js`, spec 008 ID pattern, shared with spec 027).
- [ ] T003 Implement FR-001 to FR-007 with tests for User Stories 1 to 3.
- [ ] T004 Update specs 012 and 014 data models, product scope §6.1, `docs/user-guide.md`.
- [ ] T005 Run `npm test` and `npm run bench -- --scale 10000`; record the numbers here and in spec 019 T014.
