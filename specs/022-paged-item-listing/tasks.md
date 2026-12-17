# Tasks: Name-based paging

**Input**: [spec.md](spec.md), [plan.md](plan.md)
**Status**: T001–T003 done 2026-12-17; T004 open (`contextMs` gate, not changed by this spec)

## Phase 1: Store and service

- [x] T001 `checkRecordName` and `listItemIds` in `src/spec-store.js` (plan 1). Tests in `test/spec-store.test.js`: `listItemIds returns IDs without reading records`, `listItemIds rejects a bad file name and a wrong type folder`.
- [x] T002 Name-based paging in `service.listItems` (plan 2). Tests in `test/spec-service.test.js`: `unfiltered pages equal filtered-path pages`, `unfiltered page reads only its records`, `corrupt record on the page fails, off the page does not`.
- [x] T003 Contract note in spec 009 `contracts/service.md` (plan 3).

## Phase 2: Converge

- [ ] T004 `npm test` passes; `npm run bench -- --scale 10000` passes every gate. Record the numbers in spec 019 tasks.md T014 and close spec 021 T005.
  - 2026-12-17: `npm test` 830/830. Two 10k runs, fixture in the OS temp folder: `readP95Ms` 181.1 and 150.4 (539.4 before), `incrementalSyncMs` 3,901 and 3,653, `contextMs` 3,240 and 2,353 (fail); every other gate passes.
  - `contextMs` is the slowest of 50 warm `buildContext` calls. Per call, measured outside the benchmark on the same fixture: median 1.4–1.5 s, single calls at 2.2–3.6 s, on C: and D: alike, and with the HEAD code (b0ad4d7) alike (median 1.40 s, spikes 2.6–2.9 s), so neither spec 021 nor 022 changed it. Each call stats every store file (~400 ms), walks the source tree, parses the 26 MB `scan.json` (~115 ms) and rebuilds the code graph (~290 ms). Making that gate reliable is separate work.

## Analysis (before implementing, 2026-12-17)

- A1. `service.listItems` callers: `src/cli.js` (`list`), `src/mcp-tools.js` (`spec-item-list`), `src/http-routes.js` (`GET /api/items`), the benchmark, tests. Results are unchanged on a healthy store; no caller changes.
- A2. `store.listItems` is unchanged; `test/spec-store.test.js` "type folder mismatch" on `store.listItems` still holds, and scenario 4 keeps it for the service.
- A3. Pages equal: the filtered path sorts records by `compareIds(a.id, b.id)`; record IDs equal file names (else `STORE_CORRUPT` "id mismatch", which a page still raises for its own records).
