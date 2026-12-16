# Feature Specification: Token-budgeted context compiler

**Feature Branch**: `015-context-compiler`
**Created**: 2026-11-27
**Status**: Implemented 2026-12-16, apart from the MCP tool (spec 011) and the relevance set and timing bench (spec 019). See [tasks.md](tasks.md).
**Scope**: [product scope](../../docs/product-scope.md) capability 015; covers FR-016 of the Product Specification; proves AC-08.

## Summary

`speccraft context <ID> --budget N` builds a context package for an AI agent about one item. It starts at the target, follows approved links, ranks what it finds with fixed weights, and adds items until the budget is used. The target, its open conflicts and its constraints are always included. Everything left out is listed with a reason. The same input gives the same bytes every time.

Repository text in the package is marked as untrusted data and passed through secret redaction. Today's `compileRepositoryContext` does a substring search with no budget. This spec replaces it for the CLI and MCP; the HTTP route moves in spec 011, where the HTTP adapter is rebuilt.

## User Scenarios & Testing

### User Story 1 - Give an agent what it needs for one requirement (Priority: P1)

A developer asks for context on REQ-0001 with a 2000-token budget and passes it to a coding agent. The package holds the requirement, the rule it must follow, the open conflict with REQ-0004 (imported from REQ-121), the workflow and API it touches, the implementing code and the test.

**Independent Test**: Run `speccraft context REQ-0001 --budget 2000 --format json` on the fixture. `estimatedTokens` ≤ 2000. `sections.target`, `sections.conflicts` (REQ-0004 via LINK-0005) and `sections.constraints` (RULE-0001) are present.

### User Story 2 - See what was left out and why (Priority: P1)

The developer sees each dropped item with its score and reason, so they can raise the budget or ask for a narrower task.

**Independent Test**: Run with `--budget 400`. `dropped` lists every reached item that is not in `included`, each with a reason from the fixed list.

### User Story 3 - Get the same package twice (Priority: P1)

An agent pipeline caches packages by hash. Two runs on the same store and code must give the same bytes.

**Independent Test**: Run twice. The JSON output is byte-identical.

### User Story 4 - Learn the budget is too small (Priority: P2)

If the target, conflicts and constraints alone do not fit, the command fails with the smallest budget that would work.

**Independent Test**: `--budget 200` on a requirement whose mandatory sections need more fails with `BUDGET_TOO_SMALL` and `details.minimumBudget`.

## Requirements

- **FR-001**: `buildContext({ target, task, budget })` MUST return the manifest in [data-model.md](data-model.md) section "Manifest".
- **FR-002**: Selection MUST use `buildSpecGraph` from spec 014 and `traverseKnowledgeGraph` from `src/knowledge-graph.js`, with the depth, weights and score formula in data-model section "Scoring". Weights are named constants.
- **FR-003**: The target, open conflicts and constraints MUST always be included. If they do not fit in the usable budget, the call MUST fail with `BUDGET_TOO_SMALL` and `details: { budget, usableBudget, minimumBudget }`.
- **FR-004**: The usable budget MUST be `floor(budget × 0.9)`. `estimatedTokens` MUST be at most the usable budget and so always at most `budget`.
- **FR-005**: Every reached item not included MUST appear in `dropped` with reason `over-budget` or `below-min-score`. An item reached on two paths is kept once and is not listed as dropped.
- **FR-006**: Output MUST be deterministic: no timestamps, sorted keys (`stableStringify`), ties broken by ID.
- **FR-007**: Code excerpts MUST come from files read through `src/path-guard.js`, be cut to 60 lines, pass through `redactSecrets`, and sit inside a fenced block marked as untrusted repository content.
- **FR-008**: `budget` MUST be an integer from 200 to 200000, or `VALIDATION_FAILED`. When missing, use `settings.defaultBudget` from `project.json` (4000).
- **FR-009**: `target` MUST name an existing item, or `NOT_FOUND`. A non-approved target is allowed and its status is shown, but traversal still uses approved items and links only.
- **FR-010**: CLI `speccraft context <ID> [--budget N] [--task "..."] [--format md|json]` and MCP tool `spec-context-build` MUST call `buildContext`.
- **FR-011**: `compileContext` in `src/spec-model.js` MUST keep working for the demo app. `compileRepositoryContext` in `src/platform-services.js` MUST keep working until spec 011 removes its HTTP caller.

## Edge Cases

- The target has no links: only `target` (and constraints, empty) is included; `related` is empty.
- Traversal reaches more than 5000 nodes: retry with depth − 1 and set `truncatedDepth` to the depth used.
- A linked code file is gone or outside the root: no excerpt, the code item is included as a reference only with `reason: "file-unavailable"`.
- An item is reached by two paths: it is kept once with its best score; the other is not listed as dropped.
- A conflict involves a rejected item: it is not an open conflict.
- `--task` text is given: it changes scores only through the task boost; it never adds unreached items.
- The verification cache is missing: statuses fall back to `approved`; the manifest notes `verification: "not-run"`.

## Success Criteria

- **SC-001**: AC-08 holds on the fixture: `estimatedTokens` ≤ 2000, every dropped item has a reason, open conflicts are present, and two runs are byte-identical.
- **SC-002**: On `benchmarks/labelled/context-relevance.json`, mean relevance ≥ 0.80 and mean false inclusion ≤ 0.15 (product scope §8, quality targets).
- **SC-003**: Context build takes < 2 s on the 10k-file bench fixture (spec 019 bench).
- **SC-004**: No package ever has `estimatedTokens` above `budget`; a property test over 200 random budgets confirms it.

## Assumptions

- Specs 008, 009, 010, 014 and 016 exist. Spec 016 supplies the scan cache, so code excerpts read current text.
- Token counts are estimates (`estimateTokens = ceil(chars / 4)` in `src/token-estimate.js`). The 10% margin covers estimate error.
- `src/path-guard.js` is created by spec 009 task T003. This spec, spec 016 and spec 011 reuse it.
