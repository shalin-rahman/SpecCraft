# Implementation Plan: Spec review engine and findings

**Branch**: `012-spec-review-findings` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)
**Input**: [spec.md](spec.md), [data-model.md](data-model.md)

## Summary

Two new modules and three service methods:

- `src/review-engine.js`: doc parsing, detectors, scores. Pure functions; no file or network access.
- `src/findings.js`: `normalizeMessage`, `findingFingerprint`, `recordFindings`. Spec 014 sync uses `recordFindings` too.
- `src/spec-service.js`: `reviewSpec`, `listFindings`, `resolveFinding`, and the finding guard on `createItem`, `updateItem`, `transition`.

**Technical context**: Node ESM, Node ≥ 22 (D-25). `node:crypto` for SHA-256. No new dependency.

**Reused code**:

- `createSpecService`, the internal `ctx` (`now`, `actor`, `store`, `project`, `nextId`), `pushHistory` from `src/spec-service.js` (spec 009).
- `captureEvidence(ctx, input)`: the helper extracted from `addEvidence` steps 1–7 (009 contract §8). Spec 009 owns the extraction; if 009 is already implemented without it, task T002 extracts it.
- `checkPermission` from `src/agent-permissions.js` (spec 009).
- `redactSecrets` from `src/redaction.js` (spec 009).
- `SpecError` and the error codes from `src/spec-errors.js` (spec 008).
- `createProviderRouter`, `validateProviderConfig` from `src/provider-router.js` (existing).
- `resolveInsideRoot` from `src/path-guard.js` (spec 009 T003).

## Decisions

Decisions marked "owner" were made by the project owner; "open" are choices made while writing this plan and still open for the owner to change.

1. **Owner (D-19, D-20)**: not used here directly; scores and the findings index live in `.spec/.cache` like verification state.
2. **Owner (D-26)**: impact metrics are spec 015. This spec's precision target (≥ 0.80) is product scope §8.
3. **Open**: The fingerprint is `sha256(detector | sorted targets | key)`, where `key` is the detector's `fingerprintKey` or the normalised message. The 008 data model line 215 used the message alone; a stable key stops a reworded message from creating a new finding.
4. **Confirmed by owner 2026-12-18**: Finding targets may be item IDs, `code:` refs, or new `doc:` refs (`DOC_REF_PATTERN`, added to 008 data model §2). Doc review needs targets that are not stored items.
5. **Confirmed by owner 2026-12-18**: A run auto-resolves an open finding as `fixed` only when its detector ran and all its targets were in scope. A partial run never closes findings outside its scope.
6. **Confirmed by owner 2026-12-18**: A `fixed` finding that is detected again is reopened (state `open`, resolution cleared). `accepted-risk` and `false-positive` findings stay resolved and are counted as `suppressed`.
7. **Open**: `missing-acceptance-criteria` flags all four fixture requirements, so the 008 `expected.json` review block lists `["REQ-104","REQ-121","REQ-130","REQ-140"]` (008 tasks.md updated 2026-11-27).
8. **Open**: `authorized` is not a vague term. It is a role qualifier in REQ-104.
9. **Open**: The contradiction detector is word-based (restrictive vs permissive modal, ≥ 2 shared stems). It finds the REQ-104/REQ-121 pair and no other fixture pair. Severity `high`, confidence 0.6.
10. **Open**: Scores are four dimensions per target, from open findings in this run only. No overall score (FR-008 says "not one opaque score").
11. **Open**: The LLM provider config is `project.settings.llm`, validated by `validateProviderConfig`. A missing or invalid config is `PROVIDER_UNAVAILABLE`. LLM findings are capped at severity `medium` and confidence 0.6.
12. **Open**: A `fetchImpl` option on `createSpecService` is for tests only; it is passed to `createProviderRouter`. The 009 contract lists it.
13. **Changed by owner 2026-12-18 (D-38)**: Agents need `propose` to run review (it creates proposed items) and `read` to list findings. Every manual resolution, `fixed` included, needs a human. Review runs still auto-resolve by decision 5.
14. **Open**: `findings-index.json` is a cache file. It is rebuilt from `items/finding/` when missing or unreadable, and is not reported in `writes`.
15. **Open**: Findings are excluded from `createItem`, `updateItem` and `transition`. This changes the 009 contract (§4 createItem line 209, updateItem, transition).

## Module contracts

### `src/review-engine.js`

```js
export const VAGUE_TERMS            // data model §2.1
export const ROLE_WORDS            // data model §2.2
export const DETECTORS             // array of { id, category, severity, appliesTo: "doc"|"item"|"both", pair: boolean }
export const REVIEWED_TYPES        // ["requirement","rule","workflow","entity","actor","api","data-contract","test-spec","decision"]

export function parseRequirementDoc(text, docPath)
// -> { sections: [{ id, title, body, target, startLine, endLine, hasAcceptanceCriteria, actors: [] }], diagnostics: [] }

export function runDetectors({ items, sections, allItems, detectorIds })
// items: stored items in scope; sections: parsed doc sections; allItems: every stored item (for pair and reference checks)
// -> FindingDraft[] sorted by detector, then targets

export function scoreTargets({ targets, drafts, allItems })
// -> [{ target, clarity, completeness, consistency, traceability }]

export function stem(word)
export function contentWords(text)        // lowercased, stopwords and digit runs removed, stemmed, unique
```

### `src/findings.js`

```js
export function normalizeMessage(message)
export function findingFingerprint({ detector, targets, fingerprintKey, message })
export async function recordFindings(ctx, drafts, { scope, dryRun })
// scope: { detectors: string[], targets: string[] | null }   null = whole store
// -> { created, updated, reopened, unchanged, suppressed, autoResolved, items, writes }
export async function loadFindingsIndex(ctx)
```

### `src/spec-service.js` additions

```js
reviewSpec({ paths, ids, llm }, options)        // -> { result: ReviewRunResult, writes, auditRecord }
listFindings({ state, severity, category, target, limit, cursor })   // -> { findings, counts, nextCursor }
resolveFinding(id, { resolution, rationale }, options)   // -> { result: { item }, writes, auditRecord }
```

`options` is the 009 common options object (`dryRun`, `idempotencyKey`, `actor`).

## reviewSpec order

Follows 009 §2.3:

1. Validate input: `paths` array of strings (≤ 200), `ids` array (≤ 1,000), `llm` boolean. Error `VALIDATION_FAILED`.
2. Permission: agent needs `propose`; `llm: true` also needs the project to allow network (`settings.llm` present).
3. Take the store lock.
4. Idempotency check.
5. Load: read each path (inside root, exists, size), parse sections; load `ids` items (`NOT_FOUND` on a miss); load all items.
6. Run detectors. If `llm`, run the LLM pass (data model §8). All provider failures throw `PROVIDER_UNAVAILABLE` here, before any write.
7. Capture doc evidence for doc drafts with `ctx.captureEvidence` (in memory when `dryRun`).
8. `recordFindings` with `scope = { detectors: detectors that ran, targets: in-scope targets, or null when no paths and no ids }`.
9. Compute scores.
10. If `dryRun`, return here.
11. Write findings, evidence, the findings index.
12. Append the `review.run` audit record if anything was written.
13. Store the idempotency entry.

## Project structure

```text
src/review-engine.js        new
src/findings.js             new
src/spec-service.js         edit: three methods, finding guard, fetchImpl option
test/review-engine.test.js  new: detectors, doc parsing, AC-05
test/findings.test.js       new: fingerprint, recordFindings lifecycle
test/review-service.test.js new: reviewSpec, listFindings, resolveFinding, permissions, dryRun, LLM
```

## Risks

- Word-based contradiction finds few real conflicts. The 019 labels measure it; tune the word lists there, not here.
- Pairwise checks are O(n²). Data model §2.4 limits pair candidates by shared words to keep 1,000 items under 5 seconds.
