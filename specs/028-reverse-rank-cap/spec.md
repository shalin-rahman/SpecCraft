# Feature Specification: Ranked, capped and batched brownfield candidates

**Feature Branch**: `028-reverse-rank-cap`
**Created**: 2026-12-18
**Status**: Draft, 2026-12-18. Clarifications answered by the owner 2026-12-18 (D-56); ready to plan.
**Scope**: decision D-48 in [product scope](../../docs/product-scope.md); finding 6 of the [decision review](../../docs/decision-review-2026-12-18.md); `reverse` from [spec 013](../013-brownfield-candidates/spec.md), SC-004 (under 10 s on 1k files)

## Why

On the 1k-file benchmark fixture (2026-12-18, Windows, Node 26.15.0), `reverse` took 18.3 s and 18.9 s and proposed 3,175 candidates, with 104 skipped (spec 013 T011). A dry run that writes nothing took 12.5 s; writing about 6,300 candidate and evidence files added about 6 s, and `redactSecrets` took about 2 s. One person cannot review 3,175 proposals, and the run misses the 10 s target.

## User Scenarios & Testing

### User Story 1 - A reviewer gets a reviewable batch (Priority: P1)

A tech lead runs `speccraft reverse` on a 1k-file repository. It proposes the most useful candidates first, up to a limit, and says how many more are waiting. The next run proposes the next batch.

### User Story 2 - A reviewer rejects a whole file's candidates (Priority: P1)

The candidates from a generated or vendored file are all noise. The reviewer rejects them in one command, and later runs do not propose them again.

### User Story 3 - It finishes in time (Priority: P2)

`reverse` on the 1k fixture finishes under 10 s on the CI runner.

## Requirements

- **FR-001**: Candidates are ranked: routes, then guard rules, then functions, then tests; within a kind by confidence, then by file path and key, so the order is stable.
- **FR-002**: A run proposes at most `--limit` candidates (default 200, set in `settings.reverse.limit`; D-56). The result reports `deferred`, the number left for later runs. Deferred candidates write no files.
- **FR-003**: The result groups proposed candidates by source file. A reviewer can reject every proposed candidate of one file in one step: CLI `speccraft reject --file <path> --source reverse`, and an HTTP route for the review UI (spec 018). Not over MCP (D-56). A rejected candidate is not proposed again while its code is unchanged, as spec 013 already does for single rejections (data model §6.1).
- **FR-004**: Proposing still never approves anything; batch rejection needs the same permission as rejecting one item.
- **FR-005**: Speed: profile and remove the cost found in spec 013 T011 (file writes, `redactSecrets`, idle file I/O) until the 1k run is under 10 s, as spec 021 did for sync.

## Clarifications (answered 2026-12-18)

1. **Default limit.** Recommended: 200 per run, roughly an afternoon of review. **Answer: 200 (D-56).**
2. **Batch reject command.** Options: `speccraft reject --file <path> --source reverse` (new flag on the existing reject), or `speccraft reverse --reject-file <path>`. Recommended: the first, because rejection belongs to the lifecycle commands. **Answer: `reject --file` (D-56).**
3. **HTTP and MCP.** Batch reject over HTTP for the review UI (spec 018), and not over MCP, since agents should not discard candidates in bulk. Recommended. **Answer: HTTP only (D-56).**

## Success Criteria

- **SC-001**: On the 1k fixture, a run proposes exactly the limit, reports the rest as `deferred`, and the next run proposes the next batch with no repeats.
- **SC-002**: `reverse` on the 1k fixture finishes under 10 s (spec 013 SC-004).
- **SC-003**: The brownfield labelled set keeps candidate precision ≥ 0.70 and recall ≥ 0.60.
