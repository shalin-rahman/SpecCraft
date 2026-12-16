# Data Model: Spec-vs-code comparison

**Spec**: [spec.md](spec.md) | **Date**: 2026-11-27

This file gives the exact rules and shapes. Item, link and evidence fields come from [product scope](../../docs/product-scope.md) §6, where the shared contracts are defined. If spec 008 (the store) defines a field differently, spec 008 wins and this file is updated.

## Spec graph (`src/spec-graph.js`)

```js
export function buildSpecGraph({
  items,                 // store items (envelope + body), any status
  links,                 // LINK items
  codeGraph,             // output of buildCodeGraph, or null
  includeStatuses = ["approved"],      // item statuses to keep
  includeLinkStatuses = ["approved"],  // link statuses to keep
}) // → { graph, diagnostics }
```

`graph` is a `createKnowledgeGraph` result. Specs 015 and 016 call this function; they do not build their own conversion.

Item type to knowledge node type:

| Item type | Node type |
|---|---|
| requirement, rule, workflow, api, decision | same name |
| test-spec | test |
| evidence | evidence |
| finding | finding |
| entity, actor, data-contract, clarification | same name (added to `nodeTypes` in `src/knowledge-graph.js`) |
| changeset | not a node |

Node fields: `id` = item ID, `name` = item title, `reviewState` from the status map in product scope §6.3 (`draft→candidate`, `proposed→proposed`, `approved→approved`, `deprecated→deprecated`, `rejected→rejected`), `confidence` = item confidence, `metadata: { status, version, kind: "item" }`. If the verification cache holds `verified`, `stale` or `conflicted` for the item, that value replaces `approved` as `reviewState`.

Code nodes: each code-graph node becomes `{ id: "code:" + node.id, type, name, metadata: { kind: "code", path, line, endLine } }`. Type: file → `file`, module → `module`, api → `api`, test → `test`, symbol → its `kind` (`class`, `function` or `method`). Code-graph edges are copied with the same `code:` prefix on both ends.

Links: one edge per kept LINK item, `{ id: LINK id, from, to, type, confidence, reviewState from link status, evidence: link evidence IDs }`.

- Rejected links are never kept.
- Two kept links with the same `from`, `to` and `type`: keep the lower LINK ID, add diagnostic `{ code: "duplicate-link", ids: [kept, dropped] }`.
- An endpoint `code:X` with no code node: add a placeholder node `{ id: "code:X", type: "symbol", metadata: { kind: "code", missing: true }, freshness: "stale" }` and diagnostic `{ code: "missing-code-endpoint", id: "code:X", link }`.
- An endpoint that names an item ID not in `items`: throw `SpecError("STORE_CORRUPT", ...)` with `details: { link, missing }`.

## Parser and evidence provider additions

None in this spec. Spec 013 adds symbol and route `endLine`, route tables and the `exported` flag ([013 data model](../013-brownfield-candidates/data-model.md) §1, parser changes, and §2, the evidence provider). This spec calls `BabelEvidenceProvider.scan()` from `src/evidence-provider.js` and uses `facts.scan` (for the code revision and file text), `facts.codeGraph` (for code nodes and edges) and `facts.symbols` (for `exported` and line ranges).

## Content hash

`contentHash(text, { startLine, endLine })`:

1. Replace `\r\n` with `\n`.
2. Split on `\n` and take lines `startLine..endLine` (1-based, inclusive). With no `endLine`, use the whole file.
3. Join with `\n`, sha256, lowercase hex, prefix `sha256:`.

Spec 008 owns this function. If spec 008 defines it differently, use spec 008's version.

## Link roles

| Role | Link types (approved only) | Direction |
|---|---|---|
| Implementation | `implements` | code → item |
| Implementation | `implemented-by`, `implemented-in` | item → code |
| Test | `verified-by` | item → `code:` test node |
| Test | `tests` | `code:` test node → item |
| Contradiction | `contradicts` (approved or proposed) | either |

A test link counts only when its code endpoint is a code-graph `test` node or a node in a file with `isTestFile: true`.

## Clause matching

Clauses for a requirement come from:

1. Each `acceptanceCriteria[]` entry: the `given` and `then` text. `when` is ignored because it names the action, not the condition.
2. Each approved rule linked to the requirement by an approved `governed-by` or `constrained-by` link: the rule's `condition` (008 data model, rule fields) if present, else its `statement`.

Each text is split on ` and `, `;` and `, and ` into clauses. Empty clauses are dropped. Duplicate clauses (same term set) are kept once.

Terms of a text:

1. Split camelCase and snake_case (`closeMembership` → `close`, `membership`).
2. Lowercase, then split on any run of characters outside `[a-z0-9]`.
3. Drop stopwords: `a an the is are be been must should shall may can will to of in on for with by at from and or not no if when then that this it its as`. `not` and `no` are dropped from the clause terms but they do drive heuristic H2.
4. Strip one suffix, longest first, from `ing ed es al s e`, only when at least 4 characters remain.
5. Map synonyms: `zero → 0`, `one → 1`, `none → 0`.

Code text for a requirement: the source lines `startLine..endLine` of every implementing symbol (from approved implementation links), plus, when an endpoint is a file, the whole file. Terms are extracted with the same steps.

A clause matches when the share of its terms found in the code terms is at least `CLAUSE_MATCH_THRESHOLD = 0.6`. A clause with one term needs that term. The match ratio is kept in the result.

Fixture check (for the implementer): RULE-0001's condition "balance = 0 and officer approval recorded" splits into "balance = 0" and "officer approval recorded". The first gives `balanc 0`; `closeMembership` (lines 8–11) contains `balance` and `0`, so it matches (1.0). The second gives `officer approv record`; none appear, so it is unmatched. REQ-0001 is therefore `partial` with reason `unmatched-clause`. AC-1's given "an active member with zero balance and an officer approval" also yields an unmatched "an officer approval" clause.

## Contradiction heuristics

- **H1 explicit link.** A `contradicts` link with status `approved` or `proposed` joins two approved requirements or rules. The link's `from` item gets class `contradiction`. The `to` item keeps its coverage class, gets an entry in `contradictions[]`, and its verification state becomes `conflicted`. This keeps the older, implemented requirement's coverage visible. Confidence = the link confidence. A `contradicts` link (approved or proposed) from an approved requirement or rule to a `code:` endpoint also counts: a reviewer recorded that this code breaks the item. The item gets class `contradiction`; there is no `to` item to mark. On the fixture, `LINK-0005` is `REQ-0004 contradicts REQ-0001`, so REQ-0004 is `contradiction` and REQ-0001 stays `partial` with state `conflicted`. `LINK-0006` is `REQ-0003 contradicts code:src/transactions.js#createTransaction`, so REQ-0003 is `contradiction`.
- **H2 inverted guard.** For a rule clause of the form `<term> is|equals|== <value>` (after term extraction: a term followed by a literal number or quoted string), search each implementing symbol for `if (<expr> === <value>)` or `if (<expr> == <value>)` where `<expr>` ends with that term, and the guarded block reaches `throw`, `return false`, `return null` or `return;` within 3 lines. That rejects the state the rule requires. Confidence 0.6. The guards `!==`, `!=`, `>`, `<` are consistent with the rule and never fire H2.

H2 is a pattern check on source text, not a semantic proof. The finding says so in `reason`.

## Classification rules

Severity order: `none < low < medium < high < critical`. For each approved requirement, check in this order and stop at the first match:

| Order | Class | Rule | Severity |
|---|---|---|---|
| 1 | `contradiction` | the item is the `from` end of an H1 link (to an item or a `code:` ref), or H2 fires on its implementation | high |
| 2 | `stale` | an evidence item on an approved implementation or test link has a `contentHash` that no longer matches, or its path is gone, or a link endpoint is a missing code node | medium |
| 3 | `unverifiable` | no approved implementation link, no clauses, and no candidates | low |
| 4 | `missing` | no approved implementation link | high |
| 5 | `covered` | every clause matches and at least one test link exists | none |
| 6 | `partial` | otherwise. `reasons` lists `unmatched-clause` and/or `no-test` | medium |

Candidates for `missing` and `unverifiable` are proposed implementation links, plus the top 3 exported symbols whose terms share at least 0.6 of the requirement title's terms. Candidates are suggestions only.

Undocumented entries have severity `low`.

If the scan was truncated, `missing` and undocumented results get `uncertain: true` and their severity drops one step.

## Undocumented code

A code node is a candidate when it is a symbol with `exported: true` and kind `function`, `class` or `method`, or an `api` node, and its file is not a test file.

It is documented when any of these is true:

- It is an endpoint of a link with status `approved` or `proposed`.
- Its parent class (for methods) or its file is such an endpoint.
- An evidence item's locator names its path and its line range overlaps the symbol's lines.

## Verification cache: `.spec/.cache/verification.json`

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-27T10:00:00.000Z",
  "storeRevision": "sha256:…",
  "codeRevision": "sha256:…",
  "scan": { "files": 4, "truncated": false },
  "settings": { "clauseMatchThreshold": 0.6 },
  "requirements": [
    {
      "id": "REQ-0001",
      "class": "partial",
      "severity": "medium",
      "confidence": 0.8,
      "uncertain": false,
      "reasons": ["unmatched-clause"],
      "clauses": [
        { "text": "balance = 0", "source": "RULE-0001", "terms": ["balanc", "0"], "matched": true, "ratio": 1 },
        { "text": "officer approval recorded", "source": "RULE-0001", "terms": ["officer", "approv", "record"], "matched": false, "ratio": 0 }
      ],
      "implementation": [{ "link": "LINK-0004", "code": "code:src/membership.js#closeMembership" }],
      "tests": [{ "link": "LINK-0007", "code": "code:test/membership.test.js" }],
      "contradictions": [{ "heuristic": "H1", "with": "REQ-0004", "link": "LINK-0005", "confidence": 0.7, "reason": "REQ-0004 contradicts REQ-0001 (proposed link)" }],
      "stale": [],
      "candidates": []
    }
  ],
  "undocumented": [
    { "code": "code:src/membership.js#reopenMembership", "kind": "function", "path": "src/membership.js", "line": 13, "severity": "low", "uncertain": false },
    { "code": "code:src/membership.js#requestClosure", "kind": "function", "path": "src/membership.js", "line": 3, "severity": "low", "uncertain": false },
    { "code": "code:src/routes.js#POST /members/:id/reopen", "kind": "api", "path": "src/routes.js", "line": 6, "severity": "low", "uncertain": false },
    { "code": "code:src/routes.js#POST /members/:id/transactions", "kind": "api", "path": "src/routes.js", "line": 7, "severity": "low", "uncertain": false }
  ],
  "verificationState": { "REQ-0001": "conflicted", "REQ-0002": "unverified", "REQ-0003": "conflicted", "REQ-0004": "conflicted" },
  "summary": { "covered": 0, "partial": 1, "missing": 1, "contradiction": 2, "stale": 0, "unverifiable": 0, "undocumented": 4 },
  "diagnostics": []
}
```

Notes:

- Lists are sorted by ID (`requirements` by `id`, `undocumented` by `code`). Keys are written with `stableStringify` from `src/stable-json.js`.
- `storeRevision` is `store.revision()` (008 data model §9.1, store revision). `codeRevision` is the scan `revision`. `scan.files` is the scan's file count.
- The example shows only REQ-0001, and only its two RULE-0001 clauses. The real `clauses` list also holds the acceptance-criteria clauses, sorted by `source` then `text`.
- Each `stale[]` entry is `{ evidence, path, expected, actual }`, where `actual` is `null` when the path is gone, or `{ link, code, reason: "endpoint-missing" }`.
- Each `contradictions[]` entry is `{ heuristic: "H1"|"H2", with, link?, path?, line?, excerpt?, confidence, reason }`. `excerpt` is redacted.

Verification state (product scope §6.3) per approved requirement: `contradiction`, or a non-empty `contradictions[]` → `conflicted`; else `covered → verified`, `stale → stale`, any other class → `unverified`.

## Sync and verify results

```js
service.sync({ paths, full, dryRun = false, idempotencyKey })
// → { result: SyncReport, writes: [".spec/.cache/verification.json", "FIND-…"], auditRecord }

service.verify({ failOn = "high" })
// → { report: SyncReport, failOn, failed: boolean, worst: "none"|"low"|"medium"|"high"|"critical" }
```

`SyncReport` is the cache document above. In spec 014, `paths` and `full` are accepted and ignored (every run is a full scan); spec 016 gives them meaning. `failOn` must be one of `low`, `medium`, `high`, `critical`, `none`, otherwise `VALIDATION_FAILED`. With `none`, `failed` is always false.

## Findings

`sync` (not `verify`) turns each non-`covered` result into a finding draft and passes the drafts to `recordFindings(ctx, drafts, { scope, dryRun })` from `src/findings.js` (spec 012 plan, "Module contracts"). Draft shape (spec 012 data model §1, where drafts are defined):

```js
{
  detector: "sync.partial",
  category: "partial",
  severity: "medium",
  targets: ["REQ-0001"],
  message: "1 of 2 clauses not found in code:src/membership.js#closeMembership.",
  suggestedFix: "Implement the missing clause or link the code that does.",
  fingerprintKey: "unmatched-clause",
  evidence: ["EVD-0001"],
  confidence: 0.6
}
```

| Class | Detector | Category | `fingerprintKey` |
| --- | --- | --- | --- |
| `partial` | `sync.partial` | `partial` | the result's `reasons` sorted and joined with `,` (for example `no-test,unmatched-clause`) |
| `missing` | `sync.missing` | `missing` | `missing` |
| `contradiction` | `sync.contradiction` | `contradiction` | `H1:<link ID>` or `H2:<code ref>` |
| `stale` | `sync.stale` | `stale` | the stale evidence ID or `code:` ref, sorted and joined with `,` |
| `unverifiable` | `sync.unverifiable` | `unverifiable` | `unverifiable` |
| `undocumented` | `sync.undocumented` | `undocumented` | `undocumented`; the target is the `code:` ref itself |

Severity comes from the "Classification rules" table above (undocumented is `low`; a truncated scan lowers it one step). Message templates: partial `"<n> of <m> clauses not found in <code refs>."`, missing `"No approved implementation link."`, contradiction the result `reason`, stale `"Evidence <id> no longer matches the code."`, unverifiable `"No implementation, clauses or candidates to check."`, undocumented `"Exported <kind> <name> is not linked to any spec item."`. `scope` is `{ detectors: every sync.* detector, targets: null }`, because every 014 run is a full scan; spec 016 narrows `targets` for incremental runs. The fingerprint (spec 012 data model §4.1) makes repeat runs update the same finding, and a class that no longer appears auto-resolves the finding as `fixed`. If `src/findings.js` is not present, `sync` skips this step and adds diagnostic `findings-writer-missing`.

## Audit record

One per non-dry-run `sync`:

```json
{ "operation": "sync", "actor": { "id": "<from the caller>", "kind": "human" }, "target": "*", "summary": "sync: 0 covered, 1 partial, 1 missing, 2 contradiction, 4 undocumented", "details": { "counts": { "covered": 0, "partial": 1, "missing": 1, "contradiction": 2, "stale": 0, "unverifiable": 0, "undocumented": 4 }, "created": ["FIND-…"], "updated": [] }, "idempotencyKey": "…" }
```

Field names follow the 008 data model §6 audit record (`operation`, `target`, `summary` string, `details` object). Written through spec 008's audit append; `sequence`, `hash` and `previousHash` are set there.

## Implementation notes (2026-12-16)

Settled while building, where this file was silent or could not work as written:

- **Undocumented route findings.** A route ref such as `code:src/routes.js#POST /members/:id/reopen` has a space and a colon, which `CODE_REF_PATTERN` rejects, so a finding cannot target it. Such a finding targets the route's file (`code:src/routes.js`) and uses `fingerprintKey` `undocumented:<route ref>`, so each route keeps its own finding. This follows spec 013, which links route candidates to the file for the same reason. The report keeps the full route ref. The message for a route is `"Route <METHOD> <path> is not linked to any spec item."`
- **`compareSpecToCode` inputs.** It also takes `symbols` and `routes` (the evidence provider's facts, for `exported`, line ranges and language) and `storeRevision`. Without `symbols` or `routes` it falls back to code-graph nodes. `createComparisonContext` is exported for tests.
- **`matchClause(clause, codeTerms, threshold = 0.6)`.** The optional threshold lets the report setting drive matching.
- **`extractTerms(text, { code: true })`** keeps stopwords. Code text is only searched, never matched as a clause.
- **Confidence.** `contradiction` uses the highest confidence among its own contradiction entries. Every other class uses 0.8, capped at 0.6 when all implementing code is Python.
- **Stale reasons.** A `stale` result has `reasons` `evidence-changed`, `endpoint-missing` or both.
- **H2** also accepts `=` between the term and the value (`balance = 0`, as RULE-0001 writes it), besides `is`, `equals` and `==`.
- **Truncation.** `scanRepository` now returns `truncated: true` when it leaves a supported file out at its 2,000-file cap (an added field; nothing else changes). `settings.scan.maxFiles` is not read by the scanner yet. A finding severity of `none`, which a truncated scan can give an undocumented entry, is stored as `info`.
- **Finding messages.** A `partial` message ends with `" No approved test link."` when `no-test` is a reason. A `contradiction` result gives one finding per contradiction it owns (H1 as the `from` end, or H2), not per listed one. `stale` joins `"Evidence <id> no longer matches the code."` and `"Linked code <ref> no longer exists."` sentences.
- **Auto-resolve text.** `recordFindings` takes `run` (default `review`); sync passes `sync`, so a resolved finding says `Not detected by sync run at …`.
- **`sync(input, options)`.** Options come as the second argument (CLI) or as `dryRun` and `idempotencyKey` inside the input (product scope §6.6). `writes` keeps the service's `{ path, action }` entries; the verification cache is listed as `.spec/.cache/verification.json` with action `update`.
- **`buildSpecGraph`** takes an optional `verification` map of item ID to state. A link whose item end exists but is filtered out by `includeStatuses` is dropped without a diagnostic. A link that repeats a code-graph edge replaces it.
- **Report entries.** Undocumented entries also carry `name`. Candidates are `{ link, code }` for proposed links and `{ code, score }` for symbols.
- **Fixture fallout.** Adding REQ-0004, EVD-0004 to EVD-0006 and LINK-0005 to LINK-0007 shifts the next IDs that spec 009, 010 and 012 tests create (REQ-0005, EVD-0007, LINK-0008), and a store-wide `review`/`validate` on the fixture now finds the REQ-0001/REQ-0004 contradiction (high). Those tests were updated. The spec 013 helper `expectedReverse` now counts evidence that `reverse` reuses (EVD-0006 matches the test candidate's lines).
