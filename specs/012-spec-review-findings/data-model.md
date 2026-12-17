# Data Model: Spec review engine and findings

The stored finding shape is [spec 008 data model](../008-spec-store/data-model.md) §3.12. This file defines how findings are detected, keyed, updated, scored, listed and resolved.

## 1. Requirement documents

`parseRequirementDoc(text, docPath)`:

1. Normalise line endings to `\n`. Lines are numbered from 1.
2. Skip lines inside fenced code blocks (a line starting with three backticks or three tildes opens or closes a fence).
3. A section heading matches `^(#{2,4})\s+([A-Z][A-Z0-9]*-\d+)\s+(.*)$`. Group 2 is the section ID; group 3 is the title (trimmed; may be empty).
4. A section body runs from the line after the heading to the line before the next heading of the same or a higher level (fewer or equal `#`), or to the end of the file. Deeper headings (for example `#### Acceptance criteria`) stay in the body.
5. `startLine` is the heading line. `endLine` is the last non-blank line of the body, or the heading line when the body is blank.
6. `target` is `doc:<docPath>#<ID>`, for example `doc:docs/requirements.md#REQ-130`. `docPath` is repository-relative with forward slashes.
7. Two headings with the same ID: the second gets diagnostic `duplicate-section-id` and is skipped.
8. No section found: diagnostic `{ code: "no-requirements-found", path: docPath, message: "No '## <ID> <title>' headings found" }`.

The text a detector reads is `title + "\n" + body` with Markdown list markers (`-`, `*`, `1.`) and emphasis characters (`*`, `_`, backticks) removed.

Per section:

- `hasAcceptanceCriteria` is true when the body has a line matching `^\s*(?:[-*]\s*)?(Given|When|Then)\b` (case-insensitive), or a heading or bold line matching `acceptance criteria` (case-insensitive), or a list item starting `AC-\d+`.
- `actors` is the list of role words (§2.2) found in the section text.

`DOC_REF_PATTERN` is added to `src/spec-schema.js` (spec 008):

```js
export const DOC_REF_PATTERN = /^doc:[^\s#]+(#[A-Za-z0-9_.-]+)?$/;
```

A finding target is valid when it matches `ID_PATTERN`, `CODE_REF_PATTERN` or `DOC_REF_PATTERN`.

## 2. Detectors

Every detector returns zero or more drafts:

```js
{
  detector: "review.vague-term",
  category: "ambiguity",
  severity: "medium",
  targets: ["doc:docs/requirements.md#REQ-130"],
  message: "Vague term 'quickly' has no measurable limit.",
  suggestedFix: "Replace 'quickly' with a number and unit, for example 'within 2 seconds at the 95th percentile'.",
  fingerprintKey: "quickly",          // optional; §4.1
  evidence: [],                      // filled by the service for doc targets; §4.2
  confidence: 0.6                    // optional; default 0.6
}
```

"Item text" for a stored item is `title`, `statement`, and for requirements each acceptance criterion's `given`, `when`, `then`. For a doc section it is the text in §1.

Items with status `rejected` or `deprecated` are never reviewed and never used as the other side of a pair check.

### 2.1 `review.vague-term`

- Applies to: doc sections; stored requirement, rule, workflow, api, data-contract, test-spec items.
- Category `ambiguity`, severity `medium`.
- `VAGUE_TERMS` (matched as whole words or phrases, case-insensitive):

  ```text
  quickly, fast, soon, normally, appropriate, appropriately, easy, easily,
  user-friendly, simple, efficient, efficiently, flexible, robust, secure,
  reasonable, adequate, sufficient, as needed, as appropriate, etc, and/or,
  some, several, many, few, minimal, optimal, timely, regularly,
  periodically, seamless, intuitive
  ```

- One draft per target per term. `fingerprintKey` is the term in lowercase.
- Message: `Vague term '<term>' has no measurable limit.`
- Fix: `Replace '<term>' with a measurable value (number and unit, a named role, or a listed set).`
- Fixture: REQ-130 gets two drafts, "fast" (title "Fast processing") and "quickly". No other fixture section matches.

### 2.2 `review.missing-actor`

- Applies to: doc sections; stored requirements.
- Category `incompleteness`, severity `medium`.
- `ROLE_WORDS` (singular or plural, whole word, case-insensitive):

  ```text
  user, member, customer, admin, administrator, officer, manager, operator,
  owner, system, service, staff, agent, reviewer, approver, developer,
  client, guest, visitor, employee
  ```

- Also counted as an actor: the title of any stored actor item (`ACT`) appearing as a whole phrase, case-insensitive.
- A stored requirement with a non-empty `actors` field never gets this finding.
- One draft per target. No `fingerprintKey` (the message is fixed).
- Message: `No actor is named. It is not clear who does this or who it is for.`
- Fix: `Name the actor, for example 'The system generates a statement for each member every month.'`
- Fixture: REQ-140 only. "A statement is generated every month" has no role word.

### 2.3 `review.missing-acceptance-criteria`

- Applies to: doc sections (`hasAcceptanceCriteria` false); stored requirements with an empty `acceptanceCriteria`.
- Category `incompleteness`, severity `medium`.
- Message: `No acceptance criteria.`
- Fix: `Add at least one 'Given … When … Then …' criterion.`
- Fixture: REQ-104, REQ-121, REQ-130, REQ-140 (none has criteria).

### 2.4 `review.contradiction`

- Applies to: pairs of requirements. Doc sections pair only with sections of the same review run. Stored items pair with all stored requirements; at least one side must be in scope.
- Category `contradiction`, severity `high`, confidence 0.6.
- `contentWords(text)`: lowercase, split on non-letters, drop stopwords and words shorter than 3 characters, apply `stem`, unique.
- `stem(word)`: strip the first matching suffix from `ure`, `ing`, `ed`, `es`, `e`, `s`, keeping at least 3 characters. Example: `closure` → `clos`, `closed` → `clos`, `members` → `member`.
- Stopwords:

  ```text
  a, an, the, is, are, be, to, of, for, and, or, in, on, at, by, with,
  after, before, only, when, if, may, can, must, not, should, shall, will,
  every, each, all, any, this, that, it, its, from, as, than, then, days
  ```

- Restrictive text contains one of: `only when`, `only if`, `must not`, `may not`, `cannot`, `shall not`, `never`.
- Permissive text contains one of: `may`, `can`, `is allowed to`, and is not restrictive.
- A pair is reported when one side is restrictive, the other is permissive, and they share at least 2 content words.
- Pair limit: build an index from content word to targets; compare only targets that share a word. Stop after 500 pairs per run and add diagnostic `pair-limit-reached`.
- Targets are the two targets sorted. `fingerprintKey` is the shared words sorted and joined with `,`.
- Message: `'<A>' restricts '<shared words>' but '<B>' allows it.` (A is the restrictive side.)
- Fix: `Decide which rule wins and state the exception in both, or merge them.`
- Fixture: REQ-104 ("only when", restrictive) and REQ-121 ("may", permissive) share `member` and `clos`. REQ-104 also contains `may` but counts as restrictive only. REQ-130 ("should") and REQ-140 are neither, so no other pair qualifies.

### 2.5 `review.duplicate`

- Applies to: pairs of stored items of the same type; pairs of doc sections in the same run.
- Category `duplicate`, severity `medium`.
- Jaccard similarity of `contentWords(statement)` ≥ 0.8, each set at least 3 words.
- Uses the same pair index and limit as §2.4.
- Message: `'<A>' and '<B>' say nearly the same thing (similarity <n>).`
- Fix: `Merge them or state how they differ.`

### 2.6 Stored-item detectors

These apply to stored items only.

| Detector | Applies to | Category | Severity | Condition | Fix |
| --- | --- | --- | --- | --- | --- |
| `review.rule-conflict` | rule pairs | contradiction | high | same normalised `condition` (lowercase, collapsed whitespace), different normalised `consequence` | State which rule wins, or merge them |
| `review.workflow-ambiguous-transition` | workflow | contradiction | medium | two transitions with the same `from` and `trigger`, different `to`, and neither has a `guard`. `fingerprintKey` is `from|trigger` | Add a guard to each transition |
| `review.workflow-unreachable-state` | workflow | incompleteness | medium | a state not reachable from `initialState` by transitions. One draft per state; `fingerprintKey` is the state ID | Add a transition into the state or remove it |
| `review.workflow-dead-end` | workflow | incompleteness | medium | a non-terminal state with no outgoing transition. `fingerprintKey` is the state ID | Add a transition out, or mark it terminal |
| `review.missing-error-case` | requirement with ≥ 1 acceptance criterion | incompleteness | low | no criterion's `when` or `then` contains `reject`, `error`, `fail`, `deny`, `denied`, `invalid`, `not allowed`, `cannot`, `refuse`, or a status `4\d\d` | Add a criterion for the failure case |
| `review.api-missing-error-response` | api | incompleteness | low | no response with `status >= 400` | Add the error responses |
| `review.api-missing-authorization` | api | incompleteness | medium | `authorization` missing or empty | State who may call it |
| `review.entity-missing-identifier` | entity | incompleteness | low | `identifiers` empty | Name the identifying attribute |
| `review.actor-missing-permissions` | actor with `actorKind` `person` or `role` | incompleteness | low | `permissions` empty | List what the actor may do |
| `review.stale-reference` | any stored item | stale-reference | medium or low | see below | Fix or remove the reference |

`review.stale-reference`:

- Medium: an `evidence` ID that does not exist; a requirement `actors` entry in `ACT-` form that does not exist; an api `request.schemaRef` or response `schemaRef` in `DATA-` form that does not exist. `fingerprintKey` is the missing ID.
- Low: an approved link whose other end is `deprecated` or `rejected`; a clarification whose `target` is `deprecated` or `rejected`. `fingerprintKey` is the other end's ID.

## 3. Categories

| Category | Used by |
| --- | --- |
| `ambiguity` | 012 |
| `incompleteness` | 012 |
| `contradiction` | 012, 014 |
| `duplicate` | 012 |
| `stale-reference` | 012 |
| `partial` | 014 |
| `missing` | 014 |
| `stale` | 014 |
| `unverifiable` | 014 |
| `undocumented` | 014 |

These match the spec 019 label keys. `category` in the 008 schema stays a string 1–60; the service checks it against this list.

Severity order: `info < low < medium < high < critical`.

## 4. Finding identity and lifecycle

### 4.1 Fingerprint (`src/findings.js`)

```js
normalizeMessage(m) = m.toLowerCase().replace(/\s+/g, " ").replace(/\d+/g, "#").trim()

findingFingerprint({ detector, targets, fingerprintKey, message }) =
  "sha256:" + sha256hex(
    detector + "|" + [...targets].sort().join(",") + "|" + (fingerprintKey ?? normalizeMessage(message))
  )
```

The 008 data model §3.12 `fingerprint` row is updated to this rule.

### 4.2 Draft to stored finding

| Field | Value |
| --- | --- |
| `id` | `ctx.nextId("FIND")` |
| `type` | `finding` |
| `title` | `<category>: <first 80 chars of message>` |
| `statement` | `message` |
| `status` | `proposed` |
| `source` | `inferred` |
| `confidence` | draft `confidence`, default 0.6 |
| `category`, `severity`, `targets`, `detector`, `suggestedFix` | from the draft |
| `state` | `open` |
| `resolution`, `resolutionRationale` | `null` |
| `fingerprint` | §4.1 |
| `evidence` | draft evidence IDs |
| `history` | one entry `{ at, actor, action: "create", note: "<detector>" }` |

Doc evidence: for each doc target, the service calls `ctx.captureEvidence({ kind: "doc", path, startLine, endLine })` (the shared helper from 009 contract §8 steps 1–7, which deduplicates). The evidence status follows 009: approved for a human run, proposed for an agent run. Pair findings get evidence for both sections.

### 4.3 Repeat runs (`recordFindings`)

`recordFindings(ctx, drafts, { scope, dryRun })` reads `findings-index.json` (§4.4) and, for each draft:

(Spec 021: an optional `stored` array takes the place of listing `items/finding/`, for a caller that has already listed it under the same lock. Sync passes it; review does not.)

| Existing finding with that fingerprint | Action | Counter |
| --- | --- | --- |
| none | create (§4.2) | `created` |
| `open`, and `severity`, `statement`, `suggestedFix` or `evidence` differ | update those fields, bump `version`, history `update` | `updated` |
| `open`, nothing differs | no write | `unchanged` |
| `resolved` with `fixed` | set `state: open`, clear `resolution` and `resolutionRationale`, update fields, history `reopen` | `reopened` |
| `resolved` with `accepted-risk` or `false-positive` | no write | `suppressed` |

Then, for each existing `open` finding not matched by a draft:

- If its `detector` is in `scope.detectors` and every one of its targets is in scope: set `state: resolved`, `resolution: fixed`, `resolutionRationale: "Not detected by review run at <ISO time>"`, `updatedBy` the system actor `{ id: "speccraft", kind: "system" }`, history `resolve`. Counter `autoResolved`.
- Otherwise leave it.

A target is in scope when `scope.targets` lists it. When `scope.targets` is `null` (whole store), every target is in scope except `doc:` targets: a whole-store run reads no documents, so it never closes a doc finding (clarified 2026-12-16 during implementation).

LLM findings (`llm.*` detectors) are only in `scope.detectors` when the run used `llm: true`.

### 4.4 Findings index

`.spec/.cache/findings-index.json`:

```json
{ "version": 1, "byFingerprint": { "sha256:…": "FIND-0001" } }
```

Rebuilt from `items/finding/*.json` when missing, unreadable or of a different `version`. Written after the findings. Not listed in `writes` (cache, 008 §9).

## 5. ReviewRunResult

### 5.1 Shape

```js
{
  scope: { paths: ["docs/requirements.md"], ids: [], itemCount: 0, docSectionCount: 4 },
  findings: [
    {
      id: "FIND-0001",
      category: "contradiction",
      severity: "high",
      targets: ["doc:docs/requirements.md#REQ-104", "doc:docs/requirements.md#REQ-121"],
      detector: "review.contradiction",
      title: "contradiction: 'REQ-104' restricts 'clos, member' but 'REQ-121' allows it.",
      statement: "'REQ-104' restricts 'clos, member' but 'REQ-121' allows it.",
      suggestedFix: "Decide which rule wins and state the exception in both, or merge them.",
      evidence: ["EVD-0001", "EVD-0002"],
      state: "open",
      change: "created"            // created | updated | reopened | unchanged
    }
  ],
  counts: {
    created: 8, updated: 0, reopened: 0, unchanged: 0, suppressed: 0, autoResolved: 0,
    bySeverity: { info: 0, low: 0, medium: 7, high: 1, critical: 0 },
    byCategory: { ambiguity: 2, incompleteness: 5, contradiction: 1 }
  },
  scores: [ /* §5.2 */ ],
  diagnostics: [],
  llm: null                       // or { providerId, model, findings: n, failures: [] }
}
```

- `findings` holds every finding detected in this run (not suppressed, not auto-resolved), sorted by severity descending, then `targets[0]`, then `detector`.
- In `bySeverity` and `byCategory`, counts cover `findings` only. Categories with zero are left out of `byCategory`.
- With `dryRun: true`, IDs are the IDs a real run would assign.
- The fixture doc run gives 8 findings: 2 vague-term (REQ-130 "fast", "quickly"), 1 missing-actor (REQ-140), 4 missing-acceptance-criteria, 1 contradiction (REQ-104, REQ-121). Whole-word matching keeps `may` from matching inside other words and `can` from matching `cannot`.

### 5.2 Scores

One entry per target in scope (stored item ID or doc target):

```js
{ target: "REQ-0001", clarity: 0.75, completeness: 0.5, consistency: 1, traceability: 0.5 }
```

Weights: `info` 0.05, `low` 0.1, `medium` 0.25, `high` 0.5, `critical` 1.

| Dimension | Formula, over this run's open findings on the target |
| --- | --- |
| `clarity` | `max(0, 1 - Σ weight(ambiguity))` |
| `completeness` | `max(0, 1 - Σ weight(incompleteness, missing))` |
| `consistency` | `max(0, 1 - Σ weight(contradiction, duplicate))` |
| `traceability` | stored item: `(0.5 if evidence non-empty) + (0.5 if an approved link touches it) - Σ weight(stale-reference, stale, partial, unverifiable, undocumented)`, floored at 0. Doc target: `null` |

Values are rounded to 2 decimals. Suppressed findings do not count. Sorted by target.

## 6. resolveFinding

`resolveFinding(id, { resolution, rationale }, options)`. Checks in this order:

| # | Check | Error |
| --- | --- | --- |
| 1 | `id` matches `ID_PATTERN` with prefix `FIND` | `VALIDATION_FAILED`, path `id` |
| 2 | the finding exists | `NOT_FOUND` |
| 3 | `resolution` is `fixed`, `accepted-risk` or `false-positive` | `VALIDATION_FAILED`, path `resolution` |
| 4 | actor: `fixed` needs a human or an agent with `review`; `accepted-risk` and `false-positive` need a human | `PERMISSION_DENIED`; `HUMAN_APPROVAL_REQUIRED` |
| 5 | `state` is `open` | `INVALID_TRANSITION`, details `{ id, state: "resolved", action: "resolve" }` |
| 6 | `rationale` trimmed length 1–2000 | `RATIONALE_REQUIRED` |

Effect: `state: resolved`, `resolution`, `resolutionRationale` set; `version` +1; history `{ action: "resolve", note: resolution }`; audit `finding.resolve`, target the ID, details `{ resolution }`; the redacted rationale goes into the audit `summary`.

## 7. listFindings

`listFindings({ state = "open", severity, category, target, limit = 50, cursor })`:

| Filter | Rule |
| --- | --- |
| `state` | `open`, `resolved` or `all` |
| `severity` | at or above this severity |
| `category` | exact match against §3 |
| `target` | contained in `targets` |
| `limit` | integer 1–200 |
| `cursor` | a FIND ID; results start after it |

Sort by ID ascending. `nextCursor` is the last returned ID when more remain, else `null`. `counts` is `{ info, low, medium, high, critical }` over the filtered set, ignoring `limit` and `cursor`. Agents need `read`. Bad filter values give `VALIDATION_FAILED` with the filter name as path.

Returns `{ findings: [FindingSummary], counts, nextCursor }`, where `FindingSummary` is the §5.1 finding object without `change`, plus `resolution`, `resolutionRationale`, `updatedAt`.

## 8. LLM pass

Runs when `llm: true`, after the deterministic detectors.

1. Config: `project.settings.llm` validated with `validateProviderConfig`. Missing or invalid: `PROVIDER_UNAVAILABLE`, details `{ reason: "not-configured" }`.
2. Targets: up to the first 50 in-scope targets sorted. More: diagnostic `llm-target-limit`.
3. Prompt per target (text passed through `redactSecrets` first):

   ```text
   You review software requirements. Return only a JSON array.
   Each element: {"category": "ambiguity"|"incompleteness"|"contradiction"|"duplicate",
   "severity": "info"|"low"|"medium", "message": string, "suggestedFix": string}.
   Return [] if there is no problem.
   Requirement <target>:
   <redacted text>
   ```

4. Call `router.complete({ prompt, maxTokens: 800 })`, where `router = createProviderRouter(settings.llm, { fetchImpl })`. If every provider fails for the first target: `PROVIDER_UNAVAILABLE`, details `{ failures }`, before any write. Later target failures add diagnostic `llm-target-failed`.
5. Reply text: `data.message?.content ?? data.output ?? data.text`. Parse from the first `[` to the last `]`. Not valid JSON, or an element with a bad field: diagnostic `llm-invalid-output` for that element; others are kept.
6. Draft: detector `llm.<category>`, severity capped at `medium`, confidence 0.6, at most 5 per target. Evidence: one `llm` evidence record with `locator: {}`, excerpt the redacted message, title `LLM review of <target>`.

`result.llm` is `{ providerId, model, findings: <count>, failures }`.

## 9. Audit

- `review.run`: target `"*"`, details `{ created: [ids], updated: [ids] }` (reopened and auto-resolved count as updated), summary `review: <c> created, <u> updated, <a> auto-resolved`. Only when the run writes.
- `finding.resolve`: §6.

## 10. Errors

| Case | Code |
| --- | --- |
| bad input shape | `VALIDATION_FAILED` |
| path outside root | `PATH_OUTSIDE_ROOT` |
| path or ID missing | `NOT_FOUND` |
| file over `settings.scan.maxFileBytes` | `PAYLOAD_TOO_LARGE` |
| agent lacks permission | `PERMISSION_DENIED` |
| human-only resolution by an agent | `HUMAN_APPROVAL_REQUIRED` |
| resolve a resolved finding | `INVALID_TRANSITION` |
| blank rationale | `RATIONALE_REQUIRED` |
| no provider or all providers failed | `PROVIDER_UNAVAILABLE` |
