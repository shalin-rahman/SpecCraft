# Feature Specification: Limit impact fan-out

**Feature Branch**: `023-impact-fan-out`
**Created**: 2026-12-18
**Status**: Built 2026-12-18; SC-001 open until the label review (spec 019 T018)
**Scope**: decision D-39 in [product scope](../../docs/product-scope.md); impact analysis from [spec 016](../016-impact-incremental-sync/spec.md); the impact gate (D-26) in [spec 019](../019-release-quality-gates/data-model.md)

## Why

The first quality run (2026-12-18) measured impact recall 0.85 and precision 0.40 on the draft set `benchmarks/labelled/change-impact.json`. The target is precision ≥ 0.70 (D-26).

`impact` walks up to 4 steps in both directions over approved and proposed links and code-graph edges. Three kinds of node spread a change to unrelated items:

| Node | Example from the library fixture | Effect |
|---|---|---|
| A workflow | REQ-0001 → WF-0001 → REQ-0003, REQ-0008 | Every requirement in the loan lifecycle is "affected" by a change to lending |
| A code file | REQ-0001 → `checkoutBook` → `src/loans.js` → `renewLoan` → REQ-0003 | Every requirement implemented in the same file is affected |
| A `calls` edge | `checkoutBook` ← `registerRoutes` → `renewLoan` | A route file that calls several functions joins them up |

A changed file also reaches other files only through `imports` edges, followed up to 4 steps away.

## User Scenarios & Testing

### User Story 1 - Impact names what a change touches (Priority: P1)

A tech lead runs `speccraft impact REQ-0001` before changing the lending rule. The report lists the rule, workflow and API linked to REQ-0001, and REQ-0002, which shares its implementation. It does not list renewal or return items just because they sit in the same workflow or file.

**Independent Test**: `npm run bench:quality -- --set change-impact` reports impact precision ≥ 0.70 and recall ≥ 0.80.

**Acceptance Scenarios**:

1. **Given** the library fixture, **When** `impact({ id: "REQ-0001" })` runs, **Then** `affected` contains RULE-0001, WF-0001, API-0001 and REQ-0002, and none of REQ-0003, REQ-0008, API-0002, API-0003, RULE-0003.
2. **Given** the library fixture, **When** `impact({ id: "WF-0001" })` runs, **Then** `affected` contains REQ-0001, REQ-0003 and REQ-0008 (a workflow that is the starting point is still followed).
3. **Given** the library fixture, **When** `impact({ paths: ["src/dates.js"] })` runs, **Then** `affected` contains REQ-0001, REQ-0003 and REQ-0008, reached through `src/loans.js`, which imports `src/dates.js`.

### User Story 2 - Nothing else changes (Priority: P1)

`trace`, the context compiler and every report field keep their current behavior.

## Requirements

- **FR-001**: `traverseKnowledgeGraph` takes an optional `expand(node, step)` predicate. A node for which it returns `false` is still reported but not expanded further. Without the option, traversal is unchanged.
- **FR-002**: Impact does not expand a node, other than a start node, when it is:
  - an item of type `workflow`, `actor` or `entity` (hub types);
  - a code `file` node reached through a code-graph edge (`defines`, `imports`, `calls`). A file reached through a stored link, such as `verified-by code:test/membership.test.js`, stands for its whole content and is walked, so its tests are still listed;
  - reached through a `calls` edge, or through an `imports` edge that does not touch a start node.
- **FR-003**: For path input (`paths` or `changed`), the start nodes stay as today: the changed files and their symbols. An `imports` edge that touches a start node is walked, and the importing file is expanded, so one level of importers (and their tests) is reached and reported with its real path.
- **FR-004**: The report keeps its fields. `distance` and `severity` (`direct` for one step, `indirect` otherwise) mean what they mean today.
- **FR-005**: The `change-impact` adapter in `benchmarks/adapters.js` scores rows whose path has at most two stored-link steps, "direct plus one hop" (D-39). Code-graph steps (`imports`, `defines`) are not hops between knowledge items. Rows further away stay in the report and are not scored.
- **FR-006**: `trace` (spec 016 T016) does not pass the predicate and keeps its current output.

## Success Criteria

- **SC-001**: `npm run bench:quality -- --set change-impact` reports precision ≥ 0.70 and recall ≥ 0.80 on the draft set. If the label review (spec 019 T018) changes the labels, the gate is checked again then.
- **SC-002**: `npm test` passes, including the three scenarios of User Story 1 and a `traverseKnowledgeGraph` test for FR-001.

## Out of scope

- Weighting by link type or confidence.
- Changing the CLI or MCP output format.
