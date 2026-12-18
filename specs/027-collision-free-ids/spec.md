# Feature Specification: Collision-free IDs and a mergeable audit log

**Feature Branch**: `027-collision-free-ids`
**Created**: 2026-12-18
**Status**: Draft, 2026-12-18. Clarifications answered by the owner 2026-12-18 (D-54, D-55); ready to plan.
**Scope**: decision D-47 in [product scope](../../docs/product-scope.md); finding 1 of the [decision review](../../docs/decision-review-2026-12-18.md); store layout and IDs from [spec 008](../008-spec-store/spec.md)

## Why

IDs come from counters in `.spec/project.json` (`REQ-0001`, `REQ-0002`, …), and `.spec/audit.jsonl` is one hash chain with a `sequence` number per record. Two branches that each add a requirement both create `REQ-0005`, both raise the `REQ` counter to 5, and both append audit record N with a different hash. Git merges the counter without a conflict and reports a conflict in the audit file, or merges two different `REQ-0005.json` files as one. Either way the merged store is wrong, and `doctor` reports a broken chain.

## User Scenarios & Testing

### User Story 1 - Two branches add items and merge cleanly (Priority: P1)

Two people on separate branches each add a requirement, a link and a change set, then merge both branches into `main`. Git reports no conflict in `.spec/`, every new record keeps its own ID, and `speccraft doctor` passes on the merged store.

### User Story 2 - Existing stores keep working (Priority: P1)

A store created before this spec, with `REQ-0001` style IDs and one `audit.jsonl`, still loads, validates and passes `doctor`. Its IDs never change.

## Requirements

- **FR-001**: A new item, link or change set gets an ID that two branches cannot both produce, without reading anything outside the local store. Form: prefix, creation date (UTC, `YYYYMMDD`), random base32 part, such as `REQ-20261218-7F3K` (D-54). The length of the random part is a plan decision; it must make a same-day collision between two branches negligible.
- **FR-002**: IDs already in a store stay valid and are never rewritten. Every pattern that accepts an ID (`ID_PATTERN`, evidence references, link endpoints, change set targets, HTTP route ID checks, MCP schemas, Spec Kit export) accepts both forms.
- **FR-003**: New audit records go to a segment file that no other branch writes, so a merge only adds files: one segment per day per writer, `.spec/audit/<YYYY-MM-DD>-<random>.jsonl` (D-55). The existing `audit.jsonl` stays as the first segment, read-only. Each segment is its own hash chain; `verifyAudit` checks every segment. `audit --since` and `GET /api/audit` read across segments in time order.
- **FR-004**: `project.json` counters stop changing for new IDs, so they no longer conflict. The `counters` doctor check covers old numeric IDs only.
- **FR-005**: Ordering that relied on the numeric part (`compareIds`, spec 022 name-based paging) is defined for the new form, and documented.

## Clarifications (answered 2026-12-18)

1. **ID form.** Options: (a) prefix plus a short random base32 suffix, such as `REQ-7F3K2Q` (6 characters, about 1 in 10⁹ per pair); (b) prefix plus creation time and a random part, such as `REQ-20261218-7F3K`, which sorts by creation day; (c) keep the number and add a short branch-independent suffix, `REQ-0005-7F3K`. Recommended: (b), because lists stay roughly chronological and spec 022 paging by file name still pages in creation order. **Answer: (b), D-54.** Spec 025's fingerprint finding IDs (D-52) change the same pattern; plan both together.
2. **Audit segment.** One file per day per writer (`audit/2026-12-18-<random>.jsonl`), or one file per process run. Recommended: per day per writer, which keeps the file count low. **Answer: per day per writer, D-55.**
3. **Existing `audit.jsonl`.** Keep it as the first segment, read-only. Recommended. **Answer: yes, D-55.**

## Success Criteria

- **SC-001**: A test builds two branches of one store in Git, adds records on both, merges, and gets no conflict in `.spec/` and a passing `doctor`.
- **SC-002**: Every existing test that names `REQ-0001` style IDs still passes.
