# Implementation Plan: Spec-vs-code comparison

**Branch**: `014-spec-vs-code` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

## Summary

Add `src/spec-graph.js` (store items and code graph to one knowledge graph) and `src/spec-vs-code.js` (classification, undocumented code, cache). Add `sync` and `verify` to `src/spec-service.js`, the `sync` and `verify` CLI commands, and the `spec-sync-run` MCP tool. Extend the fixture with REQ-0004 and the links that AC-07 needs (decision 9).

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+ (D-25)
**Dependencies**: `@babel/parser` (already present). No new package.
**Compatibility**: `buildCodeGraph`, `scanRepository`, `detectDrift` and `traverseKnowledgeGraph` keep their signatures. `nodeTypes` in `src/knowledge-graph.js` gains four values; existing values are unchanged.
**Verification**: `npm test`, `git diff --check`

## Decisions

1. All rules are deterministic text and graph checks. No LLM, no network. The exact rules live in [data-model.md](data-model.md).
2. Only approved links count as implementation or test evidence (product scope §6.4, where link review is defined). Proposed links are listed as candidates.
3. H1 contradiction gives the class to the link's `from` item only. The `to` item keeps its coverage class and gets `conflicted` state. Without this, REQ-0001 could not be both `partial` and part of the REQ-121 contradiction (fixture item REQ-0004) that AC-07 asks for. A `contradicts` link from an item to a `code:` ref also gives the item `contradiction` (Confirmed by owner 2026-12-18; added so the fixture can show a code-level contradiction for REQ-0003).
4. `stale` is decided by evidence `contentHash` (spec 008's function) and missing code endpoints. `detectDrift` is not used here because it compares two scans, and 014 keeps no previous scan. Spec 016 adds that.
5. `src/spec-graph.js` is the single conversion from store data to a knowledge graph. Specs 015 and 016 import it.
6. `verify` writes the cache only. `sync` writes the cache, findings (through spec 012) and one audit record. `verify` is safe to run in CI on a read-only checkout except for `.spec/.cache/`, which is gitignored. If the cache write fails with `EACCES` or `EROFS`, `verify` still returns its report and adds diagnostic `cache-write-failed`.
7. Exit code 10 comes from the CLI layer (spec 010) when `failed` is true. `verify` itself does not exit.
8. The undocumented check uses `exported` from the evidence provider, so private helpers are not reported.
9. The fixture is extended, not replaced (confirmed by owner 2026-12-18). Spec 014 keeps every 008 item and LINK-0001 to LINK-0004, and adds REQ-0004 (imported REQ-121), EVD-0004 to EVD-0006 and LINK-0005 to LINK-0007 (tasks T001). Test links point at the test file, because test node IDs fail `CODE_REF_PATTERN`.

## Affected Files

- New `src/spec-graph.js`: `buildSpecGraph`, `ITEM_NODE_TYPE`, `CODE_PREFIX = "code:"`
- New `src/spec-vs-code.js`: `extractTerms`, `splitClauses`, `requirementClauses`, `matchClause`, `findInvertedGuards`, `classifyRequirement`, `findUndocumented`, `compareSpecToCode`, `SEVERITY_ORDER`, `CLAUSE_MATCH_THRESHOLD`
- `src/spec-service.js`: `sync`, `verify`
- `src/knowledge-graph.js`: add `entity`, `actor`, `data-contract`, `clarification` to `nodeTypes`
- No parser change: `endLine`, route tables and `exported` come from spec 013, and 014 reuses `BabelEvidenceProvider` from `src/evidence-provider.js`
- CLI command files from spec 010: `sync`, `verify`
- MCP tool registry from spec 011: `spec-sync-run`
- `test/fixtures/membership-app/.spec/`: add REQ-0004, EVD-0004 to EVD-0006, LINK-0005 to LINK-0007, counters; update `expected.json` `sync` (tasks T001)
- New `test/spec-graph.test.js`, `test/spec-vs-code.test.js`, `test/spec-vs-code.service.test.js`
- New `benchmarks/labelled/req-to-impl.json`, `benchmarks/labelled/req-to-test.json` (format owned by spec 019)
- `docs/user-guide.md`: sync and verify section

## Function signatures

```js
// src/spec-vs-code.js
export const CLAUSE_MATCH_THRESHOLD = 0.6;
export const SEVERITY_ORDER = ["none", "low", "medium", "high", "critical"];
export function extractTerms(text, { code = false } = {}) // → string[] (sorted, unique)
export function splitClauses(text) // → string[]
export function requirementClauses(requirement, rulesById) // → [{ text, source, terms }]
export function matchClause(clause, codeTerms) // → { matched, ratio }
export function findInvertedGuards(ruleClauses, symbolSource) // → [{ line, excerpt, term, value }]
export function classifyRequirement(ctx, requirement) // → RequirementResult (data-model "Verification cache")
export function findUndocumented(ctx) // → UndocumentedEntry[]
export async function compareSpecToCode({ items, links, evidence, scan, codeGraph, readText, settings })
// → SyncReport without generatedAt
```

`readText(path)` returns the file text from the scan (no second disk read). `ctx` holds the spec graph, the scan, an index of links by endpoint, and the rules by ID.

## Test Plan

- Unit tests for terms, clauses, matching and H2 with small strings.
- Graph tests for the type map, duplicate links, missing code endpoints and `STORE_CORRUPT`.
- Fixture tests for AC-07, the stale case, the fixed-fixture case and determinism.
- Service tests for `dryRun`, audit count, `verify` writes, `failOn` validation and the findings hook.
- Labelled-set accuracy runs in the spec 019 bench, not in `npm test`.
