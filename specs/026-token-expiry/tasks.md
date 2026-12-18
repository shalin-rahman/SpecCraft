# Tasks: Token expiry

**Input**: [spec.md](spec.md), [plan.md](plan.md)
**Status**: Built 2026-12-18. `npm test` 944/944 pass. SC-001 and SC-002 met.

- [x] T001 Schema: optional `tokenExpiresAt` (FR-007). Test: an actor with `tokenExpiresAt` validates; one with a bad timestamp fails.
- [x] T002 `createToken` expiry, range check, result and audit details (FR-001). Tests: default 90 days from the clock; `expiresInDays` 0, 3651 and 2.5 fail with path `expires` and leave `agents.json` unchanged.
- [x] T003 `findActorByToken` with `now` (FR-003, FR-004). Tests: works at 89 days, `null` at 90; an entry without `tokenExpiresAt` still works.
- [x] T004 `revokeToken` removes `tokenExpiresAt` (FR-005). Test.
- [x] T005 `listTokens` `expiresAt` and `expired`; CLI `token list` column (FR-006). Tests.
- [x] T006 HTTP adapter passes its clock (FR-003). Test: an expired token gets 401 `AUTH_REQUIRED` with the unknown-token message.
- [x] T007 CLI `token create --expires` and the stderr date (FR-002). Test: `--expires 30`; `--expires 0` exits 2.
- [x] T008 `doctor` `tokens` warning check and `warn` output (FR-008). Tests for both User Story 2 scenarios, including exit code 0.
- [x] T009 Docs: spec 010 contract §8 and doctor row, product scope §6.5, user guide, CHANGELOG. Run `npm test`.
