# Implementation Plan: Brownfield candidates with evidence

**Branch**: `013-brownfield-candidates` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)
**Input**: [spec.md](spec.md), [data-model.md](data-model.md)

## Summary

Two new modules, parser changes and one service method:

- `src/evidence-provider.js`: the `CodeEvidenceProvider` port and `BabelEvidenceProvider`. It scans, parses once, and returns code facts (data model §2, the provider shape). Specs 014 and 016 reuse it.
- `src/reverse-engineer.js`: pure functions that turn code facts and the current store into candidate drafts and skips (data model §4 to §6). No file or network access.
- `src/parser-adapter.js` and `src/code-graph.js`: `endLine`, route tables, `handler`, exported `isTestFile` (data model §1).
- `src/spec-service.js`: `reverse({ paths, kinds }, options)`.
- `src/cli.js`: the `reverse` row from the 010 contract (line 128, where the `reverse [paths…]` command is listed).

**Technical context**: Node ESM, Node ≥ 22 (D-25). `@babel/parser` (already a dependency). No new dependency.

**Reused code**:

- `scanRepository(root)` and `hash` from `src/repository-platform.js` (existing). It returns `{ root, files: [{ path, language, bytes, hash, content }], revision }`.
- `createDefaultParserRegistry()` from `src/parser-adapter.js` (existing). `registry.parse(file)` returns `{ symbols, routes, tests, imports, exports, calls, diagnostics }`.
- `buildCodeGraph(scan, { parserRegistry })` and `isTestFile` from `src/code-graph.js` (existing; `isTestFile` gets exported).
- `createSpecService`, the internal `ctx` (`now`, `actor`, `store`, `project`, `nextId`, `captureEvidence`) from `src/spec-service.js` (spec 009).
- `checkPermission` from `src/agent-permissions.js` (spec 009).
- `resolveInsideRoot` from `src/path-guard.js` (spec 009 T003).
- `CODE_REF_PATTERN` from `src/spec-schema.js` (spec 008).
- `SpecError` and the error codes from `src/spec-errors.js` (spec 008).
- `recordFindings` is not used. Reverse creates items, not findings.

## Decisions

Decisions marked "owner" were made by the project owner; "open" are choices made while writing this plan and still open for the owner to change.

1. **Owner (D-06)**: keep the Babel graph behind a `CodeEvidenceProvider` port. A later provider (tree-sitter, LSP) implements the same `scan`.
2. **Owner (D-26)**: impact targets are spec 016. This spec's targets are candidate precision ≥ 0.70 and recall ≥ 0.60 (product scope §8, quality targets).
3. **Owner, 2026-12-16**: four candidate kinds: route → `api`, exported function or method → `requirement`, test → `test-spec`, and guard → `rule`. Python routes, entities and workflows wait for v2. They need more than a lexical parser to be useful. *Not yet implemented:* the code and spec cover the first three kinds only. Guard `rule` candidates need the spec, data model and tasks updated first.
4. **Owner, 2026-12-16**: Confidence is 0.5 for routes and tests, 0.4 for functions, 0.3 for Python functions (data model §5). All stay below imported items (0.6, spec 017 plan decision 4).
5. **Owner, 2026-12-16**: Candidates are created by the system actor `speccraft`, not the caller. The caller is the audit actor. This keeps "who wrote it" honest: the tool did, a person ran it.
6. **Open**: No new item field. A candidate is recognised by `source: "reverse-engineered"` and its link or `codeRefs`. Specs 008 and 010 stay unchanged.
7. **Owner, 2026-12-16**: a rejected candidate blocks the same key (`rejected-before`) only until the code behind it changes. If the evidence file's hash differs from the one recorded at rejection, `reverse` may propose the candidate again. A person can still create the item by hand. *Not yet implemented:* the code blocks the key forever. Recording the hash at rejection needs the spec, data model and tasks updated first.
8. **Open**: The scan reads the whole repository and filters facts by `paths`. Spec 016 adds scan options and a cache; until then this keeps the code graph complete for link checks.
9. **Open**: A `describe` block that contains other tests is not a candidate (`container`). Only the inner tests are.
10. **Open**: Scenario text comes from `// Given`, `// When`, `// Then` comments inside the test. Without them, a fixed fallback marks the scenario as not stated, so a reviewer sees it needs work.
11. **Open**: `reconstructCandidates` and `/api/reconstruct` stay until spec 011 removes them. This spec does not change them.
12. **Open**: MCP does not expose `reverse` (011 MCP contract line 88, the list of tools kept off MCP). The CLI and `POST /api/reverse` do. The HTTP body now takes `kinds` too (011 HTTP contract updated 2026-11-27).
13. **Owner, 2026-12-16**: evidence that `reverse` captures keeps the 009 contract §8 behaviour. Its source, status and author come from the actor who runs the command, so a human run gives `source: human`, `status: approved` evidence. Spec review (012) does the same. Only the candidate items and links are attributed to the system actor `speccraft` (decision 5).

## Module contracts

### `src/evidence-provider.js`

```js
export class CodeEvidenceProvider { async scan({ paths } = {}) }
export class BabelEvidenceProvider extends CodeEvidenceProvider {
  constructor({ root, parserRegistry, scanImpl })
  async scan({ paths = [] } = {})   // -> CodeFacts (data model §2)
}
```

### `src/reverse-engineer.js`

```js
export const REVERSE_KINDS            // ["route", "function", "test"]
export const REVERSE_CONFIDENCE       // data model §5 table as an object
export function normalizeRoutePath(path)        // "/members/:id/close/" -> "/members/{id}/close"
export function humanize(name)                  // data model §4.2
export function testLevel(path)                 // "unit" | "integration" | "e2e"
export function scenarioFromComments(lines, title)   // data model §4.4
export function planCandidates({ facts, kinds, items, readLines })
// facts: CodeFacts; items: every stored item (incl. links and evidence); readLines(path) -> string[] (1-based use)
// -> { drafts: [{ kind, key, item, evidence, link }], skipped: [{ kind, key, reason, by }] }
// item and link have no id yet; evidence is the captureEvidence input
```

### `src/spec-service.js` addition

```js
reverse({ paths, kinds }, options)   // -> { result: ReverseResult, writes, auditRecord }
```

`createSpecService` gets an optional `evidenceProvider` (default `new BabelEvidenceProvider({ root })`). Tests pass a stub to cover parse failures.

## reverse order

Follows the 009 contract §2.2 (order of work for mutations):

1. Validate input (data model §3). Error `VALIDATION_FAILED`, `PATH_OUTSIDE_ROOT`, `NOT_FOUND`.
2. Permission: agent needs `propose`.
3. Take the store lock (skipped for dry run).
4. Idempotency check.
5. `facts = await evidenceProvider.scan({ paths })`.
6. Load all items with `store.listItems` (every type, every status).
7. `planCandidates({ facts, kinds, items, readLines })`. `readLines` takes lines from the scanned file content, not a new disk read.
8. For each draft in order: `ctx.captureEvidence(draft.evidence)`; take the next item ID; fill `evidence: [evidenceId]`, `status`, `source`, `confidence`, actor and time fields; validate with `validateItem`; then the link (if any) the same way.
9. If nothing was drafted, return `{ result, writes: [], auditRecord: null }`.
10. If `dryRun`, return `result` and `writes` with `auditRecord: null`.
11. Write `project.json`, evidence, items and links in data model §7 order.
12. Append the `reverse.run` audit record (data model §8).
13. Store the idempotency entry. Leave the lock.

## Project structure

```text
src/evidence-provider.js          new
src/reverse-engineer.js           new
src/parser-adapter.js             edit: endLine, route tables, handler
src/code-graph.js                 edit: export isTestFile
src/spec-service.js               edit: reverse, evidenceProvider option
src/cli.js                        edit: reverse command
test/parser-adapter.test.js       edit: new parser tests
test/evidence-provider.test.js    new
test/reverse-engineer.test.js     new
test/brownfield.test.js           new: AC-06 and the service tests
test/cli-reverse.test.js          new
```

## Risks

- Every exported function becomes a requirement candidate. On a large codebase that is a long review queue. The 019 brownfield set measures precision; if it is below 0.70, narrow the function rule there (for example, only functions reached from a route), not here.
- Route tables in other shapes (`router.route("/x").get(h)`, decorators) are not detected. The 019 set shows how many are missed.
- Python line ranges come from indentation, so a multi-line string at column 0 can end a range early. Evidence is still valid, only shorter.
