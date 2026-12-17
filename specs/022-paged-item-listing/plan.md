# Implementation Plan: Name-based paging

**Spec**: [spec.md](spec.md) · **Created**: 2026-12-17

## Current behaviour

`service.listItems` (`src/spec-service.js`) calls `store.listItems({ type, source, tag }, { shared: true })`, which runs `readFolder` on every type folder (one `stat`, and one read on a cache miss, per file), then filters by status, sorts by `compareIds`, drops IDs up to `cursor` and `structuredClone`s the first `limit`.

## Design

1. `src/spec-store.js`: factor the per-name checks out of `readFolder` into `checkRecordName(absolute, name, prefixCheck, folderType)`, which returns the ID or throws `STORE_CORRUPT`. Add `listItemIds({ type } = {})`: the unknown-type check and `requireInitialized` from `listItems`, then for each folder (sorted, as `listItems`) `listJsonFiles` and `checkRecordName`. It returns the IDs.
2. `src/spec-service.js` `listItems`: when `status`, `source` and `tag` are all undefined, take `store.listItemIds({ type })`, sort with `compareIds`, keep IDs after `cursor`, read the first `limit` with `findItem` (unshared copies, so no `structuredClone`), drop nulls (FR-004), and set `nextCursor` to the page's last ID when more IDs follow. Otherwise run the current code.
3. Contract note in `specs/009-item-lifecycle/contracts/service.md` under `listItems`.

## Risks

- **Corrupt files outside the page go unreported by that call**: accepted on 2026-12-17 as decision D-36 in `docs/product-scope.md`. `doctor` and filtered lists still find them.
- **Order**: `compareIds` on IDs is the order the current code sorts records in, by the same IDs.
- **Missing file mid-call**: before, `readRecord` returned null for a vanished file and the sort then failed on it. Now the page leaves it out, which may return fewer than `limit` items with a `nextCursor`.
