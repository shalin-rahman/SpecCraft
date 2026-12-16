# Implementation Plan: Token-budgeted context compiler

**Branch**: `015-context-compiler` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

## Summary

Add `src/context-compiler.js` (traverse, score, select, render) and `src/token-estimate.js`. Reuse `src/path-guard.js` from spec 009. Add `buildContext` to `src/spec-service.js`, the `context` CLI command and the `spec-context-build` MCP tool. Keep the two old context functions for their current callers.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+ (D-25)
**Dependencies**: none new
**Compatibility**: `compileContext` (`src/spec-model.js`, used by `src/app.js` line 84 and `test/spec-model.test.js`) and `compileRepositoryContext` (`src/platform-services.js`, used by `src/platform-http.js` lines 154 and 158 and `test/platform.test.js` lines 42 and 54) are unchanged
**Verification**: `npm test`, `git diff --check`

## Decisions

1. Rank by links, not text search. Text only adjusts scores through the task boost. The weights in [data-model.md](data-model.md) are a starting point; spec 019's labelled set tunes them, and any change is a dated note in this plan.
2. Traverse approved items and approved links only. Proposed knowledge is not context for an agent, except open conflicts, which the agent must see.
3. Measure each rendered block before adding it, so the budget check is exact for the estimate we use. Keep a 10% margin for estimate error.
4. Greedy fill that skips items that do not fit and keeps going. This uses the budget better than stopping at the first miss, and it is still deterministic.
5. No timestamps in the manifest. Revisions identify the input instead.
6. `src/path-guard.js` is created by spec 009 task T003. This spec reuses it and does not move code out of `src/platform-http.js`.
7. Migration: `compileContext` stays as long as the demo app exists (v2 plan decides its removal). `compileRepositoryContext` stays until spec 011 points `/api/context` at `buildContext`; 011 then removes the function and its two tests in `test/platform.test.js`.

## Affected Files

- New `src/context-compiler.js`: `DISTANCE_WEIGHT`, `LINK_WEIGHT`, `STATUS_WEIGHT`, `FRESHNESS_WEIGHT`, `MIN_SCORE`, `MARGIN = 0.1`, `scoreReached`, `collectConflicts`, `collectConstraints`, `renderItem`, `renderCode`, `selectWithinBudget`, `compileContextPackage`
- `src/path-guard.js` (reused from spec 009 task T003)
- New `src/token-estimate.js` (product scope §6.11)
- `src/spec-service.js`: `buildContext`
- CLI command table (spec 010): `context`
- MCP registry (spec 011, or the stub from spec 010 if 011 is not built): `spec-context-build`
- New `test/context-compiler.test.js`, `test/path-guard.test.js` (new cases only), `test/token-estimate.test.js`
- New `benchmarks/labelled/context-relevance.json`
- `docs/user-guide.md`: context section

## Function signatures

```js
// src/context-compiler.js
export function scoreReached(reached, { task }) // → [{ id, kind, score, path }]
export function collectConflicts({ target, links, findings, itemsById }) // → [{ id, link | finding }]
export function collectConstraints({ target, links, itemsById }) // → [{ id, link }]
export function renderItem(item, { verificationState, path, note }) // → string
export async function renderCode(codeRef, { info, readGuarded, maxLines = 60, path }) // → { text, excerpt, available, info }
export function renderCodeReference(codeRef, { info, unavailable, path }) // → string
export function selectWithinBudget({ header, mandatory, ranked, budget, usableBudget }) // → { included, dropped, chars }
export async function compileContextPackage({ target, task, budget, items, links, findings, verificationState, verification,
  codeInfo, readGuarded, revisions }) // → Manifest
// codeInfo(ref) → { kind, path, line, endLine, test } | null; readGuarded(path) → string | null (implemented 2026-12-16)

// src/spec-service.js
async buildContext({ target, task = null, budget }) // → Manifest
```

## Test Plan

- Unit tests for the score formula and each weight table entry used by the fixture.
- Fixture tests for AC-08, the small-budget error, determinism and redaction.
- A property test over random budgets for the never-over-budget rule.
- Path guard tests for `..`, absolute paths and symlinks out of the root.
- Relevance numbers run in the spec 019 bench.
