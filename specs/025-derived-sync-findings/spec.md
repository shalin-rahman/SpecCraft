# Feature Specification: Sync findings as derived state

**Feature Branch**: `025-derived-sync-findings`
**Created**: 2026-12-18
**Status**: Draft, 2026-12-18. Clarifications answered by the owner 2026-12-18 (D-52, D-53); ready to plan
**Scope**: decision D-41 in [product scope](../../docs/product-scope.md); findings from [spec 012](../012-spec-review-findings/spec.md) and sync from [spec 014](../014-spec-vs-code/spec.md); store layout in product scope §6.1

## Why

`sync` records each result as a finding item: one JSON file in `.spec/items/finding/` per missing, partial, contradicting, stale, unverifiable requirement and per undocumented exported symbol. On the 10k benchmark fixture one full sync wrote about 30,000 finding files. In a real repository all of them are committed, show up in pull requests, and make every listing of the store slower (specs 020 to 022 worked around the read cost).

Sync results are derived from the code and the approved spec, and every run rebuilds them, like the verification state that D-20 already keeps in `.spec/.cache/`. What a person decides about a finding (that a gap is an accepted risk, or a false positive) is not derived and must stay in Git.

## User Scenarios & Testing

### User Story 1 - Sync does not flood Git (Priority: P1)

A developer runs `speccraft sync` on a large repository. `git status` shows no new files under `.spec/items/finding/`. `speccraft findings` still lists every open sync finding.

**Acceptance Scenarios**:

1. **Given** the membership fixture, **When** `sync` runs, **Then** no file is written under `.spec/items/finding/`, and `listFindings()` returns the same sync findings as before this change (same categories, severities, targets, messages and fingerprints).
2. **Given** an open sync finding, **When** a person resolves it as `accepted-risk` or `false-positive` with a rationale, **Then** one finding file with that resolution is written to Git, and later syncs do not reopen it while its fingerprint matches.
3. **Given** a resolved sync finding in Git whose code changes so the fingerprint no longer matches, **When** sync runs, **Then** a new open finding appears in the cache (spec 012 fingerprint rules).
4. **Given** a sync finding whose cause is fixed, **When** sync runs, **Then** it disappears from the cache. No file is written.

### User Story 2 - Existing stores move over (Priority: P1)

A team upgrades with thousands of open sync finding files committed. The first sync after the upgrade removes open sync finding files from `.spec/items/finding/`, keeps resolved ones, records one audit record that lists how many were removed, and the next commit shrinks the store.

### User Story 3 - Review findings are unchanged (Priority: P2)

Findings from `speccraft review` (spec 012 detectors) stay finding items in Git as today. They describe documents that people edit, and the review flow resolves them.

## Requirements

- **FR-001**: `sync` writes open findings of the `sync.*` detectors to `.spec/.cache/sync-findings.json`, not to item files. The file holds the full finding records, sorted by ID, written with `stable-json`.
- **FR-002**: `listFindings`, `getItem` for a sync finding ID, the context compiler's conflict section, MCP `spec-findings-list` and HTTP `GET /api/findings` read stored findings and cached sync findings as one list.
- **FR-003**: `resolveFinding` on a cached sync finding with `accepted-risk` or `false-positive` writes that finding as an item file with the resolution (human actor, D-38), audited as today. `fixed` on a sync finding is refused with `VALIDATION_FAILED`: sync decides when a gap is fixed.
- **FR-004**: When sync builds its findings, a stored resolved finding with the same fingerprint suppresses the draft (spec 012 §4 rules).
- **FR-005**: Migration: the first sync that finds open `sync.*` finding items deletes their files, adds them to the cache, and writes one audit record `findings.migrate` with the count. Resolved ones stay.
- **FR-006**: `verify` behaves as today; it already writes no findings.
- **FR-007**: The sync audit record keeps its counts (created, updated, auto-resolved), counted against the previous cache.

## Clarifications (answered 2026-12-18)

1. **Finding IDs.** Cached sync findings need IDs that agents and people can pass to `resolveFinding`. Store IDs (`FIND-0001`) come from a counter in the store; a cache rebuilt on another machine would number them differently. Recommended: an ID derived from the fingerprint, for example `FIND-S3F9A2C41`, which needs a change to the ID pattern in spec 008. Alternative: keep counter IDs and accept that they differ between clones. **Answer: fingerprint IDs (D-52).** The pattern change ships with spec 027's new ID form, so spec 008's ID pattern changes once; plan the two together.
2. **Shared CI.** With findings in the cache, a CI job and a developer see the same findings only if both run sync. Recommended: accept that, since `verify` is the CI command (spec 014 decision 6) and recomputes everything. Alternative: commit a summary file with counts per class. **Answer: accept it (D-53).**

## Success Criteria

- **SC-001**: After a full sync of the 10k benchmark fixture, `.spec/items/finding/` holds no files, and `incrementalSyncMs` and `readP95Ms` stay within their gates.
- **SC-002**: `npm test` passes, with tests for the four scenarios of User Story 1 and the migration of User Story 2.

## Out of scope

- Moving review findings (spec 012) to the cache.
- A finding history across syncs beyond what the cache holds.
