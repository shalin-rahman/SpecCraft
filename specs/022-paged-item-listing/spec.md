# Feature Specification: Name-based paging for unfiltered item lists

**Feature Branch**: `022-paged-item-listing`
**Created**: 2026-12-17
**Status**: Implemented 2026-12-17; benchmark gate `contextMs` still open (see [tasks.md](tasks.md) T004)
**Scope**: spec 019 performance gate `readP95Ms` (under 500 ms at 10k files); service contract in [spec 009](../009-item-lifecycle/contracts/service.md) §`listItems`

## Why

After spec 021 the 10k benchmark passes every gate but `readP95Ms`: 539.4 ms on 2026-12-17, with the fixture in the OS temp folder on C:. On the D: drive it measured 407–472 ms: close to the limit wherever it runs. `readP95Ms` alternates `getItem` and `listItems({ limit: 50 })`. The list call is the slow one. To return 50 items it reads all ~30,300 items, because the service sorts and pages after the store has returned every record. Even with every record in the process cache, that means one `stat` per file to check it has not changed: 310–370 ms at best on that disk for 30,284 finding files, with runs above 600 ms (measured 2026-12-17). No faster form of `stat` helps: callback `stat` saved about 30 ms, `statSync` took about 1,070 ms, and a larger libuv pool made reads slower.

Without a `status`, `source` or `tag` filter, the page is decided by IDs alone, and the IDs are the file names.

## User Scenarios & Testing

### User Story 1 - Browse a large store (Priority: P1)

An agent calls `spec-item-list` (or a person runs `speccraft list`, or the web UI loads `/api/items`) on a store with 30,000 findings. The first page of 50 returns in well under 500 ms, and so does each next page.

**Independent Test**: `npm run bench -- --scale 10000` reports `readP95Ms` below 500.

### User Story 2 - Same pages (Priority: P1)

On a healthy store, every unfiltered page has the same items, in the same order, with the same `nextCursor`, as before.

**Acceptance Scenarios**:

1. **Given** a store with items of several types, **When** `listItems({ limit, cursor })` pages through it, with and without `type`, **Then** the pages equal those of the filtered path (which reads every record).
2. **Given** an item file whose content is corrupt, **When** an unfiltered page includes it, **Then** the call fails with `STORE_CORRUPT`, as before.
3. **Given** an item file whose content is corrupt, **When** an unfiltered page does not include it, **Then** the call returns that page. (Before: `STORE_CORRUPT`.) `doctor`, filtered lists and `search` still read every record and report it.
4. **Given** a file name that is not a valid item ID, or an ID in the wrong type folder, **When** any unfiltered page is listed, **Then** the call fails with `STORE_CORRUPT`, as before: names are checked for the whole store.

## Requirements

- **FR-001**: `store.listItemIds({ type })` returns the item IDs from the file names in `items/<type>/` (every type when `type` is omitted), with the same name checks as `listItems` (`invalid file name`, `type folder mismatch`) and the same `VALIDATION_FAILED` for an unknown type. It reads no record.
- **FR-002**: `service.listItems` without `status`, `source` and `tag` sorts those IDs with `compareIds`, applies `cursor` and `limit`, and reads only the page's records. `nextCursor` is the last ID of the page when more IDs follow, as before.
- **FR-003**: With any of `status`, `source` or `tag`, `listItems` reads every record as before.
- **FR-004**: An ID whose file disappears between the directory read and the record read (a checkout during the call) is left out of the page.
- **FR-005**: The spec 009 service contract records the narrowed `STORE_CORRUPT` behaviour (scenario 3), dated.

## Success Criteria

- **SC-001**: `npm run bench -- --scale 10000` passes every gate, including `readP95Ms` below 500.
- **SC-002**: `npm test` passes, with tests for each acceptance scenario.

## Out of scope

- `search`, `getProject` and filtered lists still read every record; their gates pass.
- `getItem` reads all links for the incoming and outgoing lists; links number about 1,000 at 10k.
