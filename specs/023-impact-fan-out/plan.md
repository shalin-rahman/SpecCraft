# Implementation Plan: Limit impact fan-out

**Branch**: `023-impact-fan-out` | **Date**: 2026-12-18 | **Spec**: [spec.md](spec.md)

## Summary

Add an `expand` predicate to the shared graph traversal and use it only in impact. For path input, walk `imports` edges that touch a changed file, so importers are reached one level out. Score impact rows with at most two stored-link steps.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+
**Dependencies**: none new
**Verification**: `npm test`; `npm run bench:quality -- --set change-impact`

## Steps

1. `src/knowledge-graph.js`, `traverseKnowledgeGraph`: new option `expand = () => true`. After a neighbour is recorded as a result, it is queued for expansion only if `expand(node, { edge, traversal })` is true. Starting nodes are always expanded.
2. `src/impact.js`:
   - `HUB_ITEM_TYPES = ["workflow", "actor", "entity"]`.
   - `impactExpand(ctx)` returns the predicate of FR-002. Item types come from `ctx.itemsById`; code nodes from `ctx.nodesById` (`type: "file"`).
   - `walkFrom(ctx, starts, depth, { expand })` passes the predicate on to `traverseWithRetry`. `impactFromItem` and `impactFromPaths` pass `impactExpand(ctx)`; `trace` passes nothing (FR-006).
   - `impactExpand(ctx, starts)` walks an `imports` edge that touches a start node (FR-003). First built by adding importers as start nodes; changed the same day because start nodes are left out of the report, so the importing test file vanished from `tests`, and requirements reached through an importer showed distance 1 with a path that did not begin at the changed file.
3. `benchmarks/adapters.js`, `change-impact`: keep rows with at most two stored-link steps (FR-005). Update the spec 019 data model "As built" note.
4. Tests:
   - `test/knowledge-graph.test.js`: `expand false reports the node but does not walk past it`.
   - `test/impact.test.js`, on the library fixture built by `benchmarks/fixture-store.js`: the three User Story 1 scenarios.
   - Existing impact and trace tests keep passing. Where an existing impact test relied on walking through a workflow or file, update its expectation and note the reason in tasks.md.

## Risks

- Recall may drop: a real effect through a shared workflow is no longer reported. The change-impact set measures that, and recall must stay ≥ 0.80.
- `imports` one level misses longer chains, for example `routes.js` → `loans.js` → `dates.js`. That is intended (D-39).
