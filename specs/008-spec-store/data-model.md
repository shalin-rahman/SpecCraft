# Data model: `.spec/` store

**Status**: Implemented, 2026-12-16
**Owner module**: `src/spec-schema.js`

This file defines every stored shape and its validation rules. `validateItem`, `validateLink`, `validateChangeset`, `validateProject` and `validateAgents` implement exactly these rules. Each failure is reported as `{ path, rule, message }` in `SpecError("VALIDATION_FAILED", …, { fields: [...] })`. Validators collect every failure; they do not stop at the first.

Rule names used in `details.fields[].rule`: `required`, `type`, `enum`, `pattern`, `minLength`, `maxLength`, `min`, `max`, `maxItems`, `unique`, `reference`, `unknown`, `consistency`, `forbidden`.

## 1. Exports of `src/spec-schema.js`

```js
export const SCHEMA_VERSION = 1;
export const ITEM_TYPES = Object.freeze(["requirement", "rule", "workflow", "entity", "actor", "api",
  "data-contract", "test-spec", "decision", "clarification", "evidence", "finding"]);
export const PREFIXES = Object.freeze({ requirement: "REQ", rule: "RULE", workflow: "WF", entity: "ENT",
  actor: "ACT", api: "API", "data-contract": "DATA", "test-spec": "TEST", decision: "ADR",
  clarification: "CLAR", evidence: "EVD", finding: "FIND", link: "LINK", changeset: "CS" });
export const STATUSES = Object.freeze(["draft", "proposed", "approved", "deprecated", "rejected"]);
export const SOURCES = Object.freeze(["human", "imported", "inferred", "reverse-engineered"]);
export const ACTOR_KINDS = Object.freeze(["human", "agent", "system"]);
export const LINK_STATUSES = Object.freeze(["proposed", "approved", "rejected"]);
export const CHANGESET_STATUSES = Object.freeze(["open", "applied", "rejected", "conflicted"]);
export const ID_PATTERN = /^(REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND|LINK|CS)-(\d{4,})$/;
export const CODE_REF_PATTERN = /^code:[^\s#]+(#[A-Za-z0-9_$.<>-]+)?$/;
export const DOC_REF_PATTERN = /^doc:[^\s#]+(#[A-Za-z0-9_.-]+)?$/;   // finding targets in Markdown docs (spec 012)

export function formatId(prefix, n)           // "REQ", 7 -> "REQ-0007"; 12345 -> "REQ-12345"
export function parseId(id)                    // "REQ-0007" -> { prefix: "REQ", n: 7, type: "requirement" } or null
export function typeForId(id)                  // "REQ-0007" -> "requirement"; "LINK-0001" -> "link"; else null
export function compareIds(a, b)               // numeric within prefix; prefixes compared as strings
export function validateItem(item)             // returns item; throws SpecError VALIDATION_FAILED
export function validateLink(link)
export function validateChangeset(changeset)
export function validateProject(project)
export function validateAgents(agents)
```

`parseId` rejects `n = 0` and leading zeros beyond 4-digit padding (`REQ-00007` is invalid; `REQ-0007` and `REQ-10000` are valid).

`KNOWLEDGE_RELATIONSHIP_TYPES` is imported from `src/knowledge-graph.js` for link `type`; it is not copied.

## 2. Common field rules

| Field | Rule |
| --- | --- |
| `id` | required; matches `ID_PATTERN`; prefix matches `PREFIXES[type]` (`consistency`) |
| `type` | required; one of `ITEM_TYPES` |
| `title` | required string; trimmed length 1–200 |
| `statement` | required string; trimmed length 1–4000 |
| `status` | required; one of `STATUSES` |
| `source` | required; one of `SOURCES` |
| `confidence` | required number 0–1. If `source !== "human"` and `status !== "approved"`, max 0.8 |
| `version` | required integer ≥ 1 |
| `tags` | array, max 20 items, unique, each matches `^[a-z0-9][a-z0-9-]{0,39}$`; default `[]` |
| `evidence` | array of IDs with prefix `EVD`, unique, max 100; default `[]`. Existence is checked by the service, not the schema |
| `reviews` | array of review objects (§2.1), max 200; default `[]` |
| `history` | array of history entries (§2.2), max 50 (oldest dropped by the service); default `[]` |
| `createdAt`, `updatedAt` | required ISO 8601 UTC strings matching `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`; `updatedAt >= createdAt` |
| `createdBy`, `updatedBy` | required actor object (§2.3) |

Unknown top-level fields fail with rule `unknown`. Relationship fields such as `relatedRequirements` are not allowed; relationships live in link files.

### 2.1 Review

```json
{ "reviewer": { "id": "claude-code", "kind": "agent" }, "verdict": "approve", "comment": "Matches the code.", "at": "2026-11-27T10:00:00.000Z", "advisory": true }
```

- `verdict`: `approve | request-changes | reject | comment`.
- `comment`: string 0–2000.
- `advisory`: boolean; `true` when `reviewer.kind !== "human"`.

### 2.2 History entry

```json
{ "version": 2, "at": "…", "actor": { "id": "shalin", "kind": "human" }, "action": "update", "changeset": null }
```

`action`: `create | update | propose | approve | reject | deprecate | rework | review | changeset-apply | resolve | reopen`. `resolve` and `reopen` are used only on findings (spec 012). `changeset`: CS ID or `null`. `note`: optional string 0–200; spec 012 uses it for the detector name or the resolution. The full record is in the audit log; this is a short local trail.

### 2.3 Actor

```json
{ "id": "shalin", "kind": "human" }
```

`id`: string 1–100, no control characters. `kind`: one of `ACTOR_KINDS`. The deterministic engines use `{ "id": "speccraft", "kind": "system" }`.

## 3. Type-specific fields

All fields below are optional unless marked required. Strings have a 2000-character limit unless stated. Lists have a 100-item limit unless stated.

### 3.1 requirement (`REQ`)

| Field | Rule |
| --- | --- |
| `kind` | required; `functional | non-functional | constraint | integration | compliance` |
| `priority` | required; `low | medium | high | critical`; default `medium` |
| `rationale` | string |
| `actors` | array of strings 1–100 chars, unique. A value may be an `ACT` ID or a plain name |
| `preconditions` | array of strings |
| `postconditions` | array of strings |
| `acceptanceCriteria` | array of `{ id, given, when, then }`; `id` matches `^AC-\d+$` and is unique in the item; `given`, `when`, `then` required strings 1–1000 |

### 3.2 rule (`RULE`)

| Field | Rule |
| --- | --- |
| `ruleKind` | required; `validation | calculation | authorization | constraint | policy` |
| `condition` | required string |
| `consequence` | required string |
| `exceptions` | array of strings |

### 3.3 workflow (`WF`)

| Field | Rule |
| --- | --- |
| `states` | required array, 1–100, of `{ id, name, terminal }`; `id` matches `^[A-Z][A-Z0-9_]{0,59}$` and is unique; `name` 1–100; `terminal` boolean, default `false` |
| `initialState` | required; one of `states[].id` (`reference`) |
| `transitions` | array of `{ from, to, trigger, guard }`; `from` and `to` must be state IDs (`reference`); `trigger` 1–200; `guard` string or omitted; `from` may not be a terminal state (`consistency`) |

At least one state must have `terminal: true` (`consistency`).

### 3.4 entity (`ENT`)

| Field | Rule |
| --- | --- |
| `attributes` | array of `{ name, type, required, description }`; `name` matches `^[A-Za-z_][A-Za-z0-9_]{0,99}$`, unique; `type` 1–100; `required` boolean |
| `identifiers` | array of attribute names (`reference`) |

### 3.5 actor (`ACT`)

| Field | Rule |
| --- | --- |
| `actorKind` | required; `person | role | system | external` |
| `permissions` | array of strings 1–200 |

### 3.6 api (`API`)

| Field | Rule |
| --- | --- |
| `method` | required; `GET | POST | PUT | PATCH | DELETE | HEAD | OPTIONS` |
| `path` | required; starts with `/`; max 500; no whitespace |
| `request` | `{ contentType, schemaRef }`; `schemaRef` is a `DATA` ID or omitted |
| `responses` | array of `{ status, description, schemaRef }`; `status` integer 100–599, unique |
| `authorization` | string |

`(method, path)` uniqueness across API items is checked by the service (`VALIDATION_FAILED`, rule `unique`).

### 3.7 data-contract (`DATA`)

| Field | Rule |
| --- | --- |
| `format` | required; `json-schema | openapi-component | free-text` |
| `schema` | required; object when format is `json-schema` or `openapi-component`, string otherwise (`consistency`); serialized size ≤ 64 KB |
| `schemaVersion` | string 1–50 |

### 3.8 test-spec (`TEST`)

| Field | Rule |
| --- | --- |
| `level` | required; `unit | integration | e2e | manual` |
| `scenarios` | required array, 1–100, of `{ id, given, when, then }`; `id` matches `^SC-\d+$`, unique |
| `codeRefs` | array of strings matching `CODE_REF_PATTERN` |

### 3.9 decision (`ADR`)

| Field | Rule |
| --- | --- |
| `context` | required string |
| `decision` | required string |
| `consequences` | string |
| `alternatives` | array of `{ option, reason }`, both strings 1–1000 |
| `decidedAt` | ISO date `YYYY-MM-DD` |

### 3.10 clarification (`CLAR`)

| Field | Rule |
| --- | --- |
| `target` | required item ID (existence checked by the service) |
| `question` | required string 1–2000. `statement` repeats it for search |
| `answer` | string or `null`; default `null` |
| `state` | required; `open | answered | withdrawn` |
| `answeredBy` | actor or `null` |
| `answeredAt` | ISO timestamp or `null` |

`state: "answered"` requires non-null `answer`, `answeredBy` and `answeredAt` (`consistency`).

### 3.11 evidence (`EVD`)

| Field | Rule |
| --- | --- |
| `kind` | required; `code | test | doc | human-note | llm` |
| `locator` | required object `{ path, startLine, endLine, symbol, url }`. For `code`, `test` and `doc`: `path` required (repository-relative, forward slashes, no `..` segment), `startLine` and `endLine` integers ≥ 1 with `endLine >= startLine`. For `human-note` and `llm` all locator fields are optional |
| `excerpt` | required string 0–500, already redacted |
| `contentHash` | `sha256:` + 64 lowercase hex; required when `locator.path` is set |
| `capturedAt` | required ISO timestamp |

`title` is generated (`src/membership.js:12-30` or the first 80 chars of a note). `statement` repeats the excerpt.

### 3.12 finding (`FIND`)

Detection rules and categories are owned by [spec 012](../012-spec-review-findings/spec.md). The stored shape is:

| Field | Rule |
| --- | --- |
| `category` | required string 1–60 (enum defined in spec 012) |
| `severity` | required; `info | low | medium | high | critical` |
| `targets` | required array, 1–20, each matching `ID_PATTERN`, `CODE_REF_PATTERN` or `DOC_REF_PATTERN` |
| `detector` | required string, the rule ID that produced it, e.g. `review.vague-term` |
| `suggestedFix` | string |
| `state` | required; `open | resolved` |
| `resolution` | `null` or `fixed | accepted-risk | false-positive` |
| `resolutionRationale` | string or `null` |
| `fingerprint` | required; `sha256:` + 64 lowercase hex. Computed by `findingFingerprint` in `src/findings.js` from detector, sorted targets and a key ([spec 012 data model](../012-spec-review-findings/data-model.md) §4.1, the fingerprint rule); used to avoid duplicate findings |

`state: "resolved"` requires `resolution` and `resolutionRationale` (`consistency`).

## 4. Link (`.spec/links/LINK-0001.json`)

```json
{
  "id": "LINK-0001",
  "from": "REQ-0001",
  "to": "code:src/membership.js#closeMembership",
  "type": "implemented-in",
  "status": "proposed",
  "source": "reverse-engineered",
  "confidence": 0.6,
  "evidence": ["EVD-0002"],
  "rationale": "",
  "version": 1,
  "createdAt": "…", "createdBy": { "id": "speccraft", "kind": "system" },
  "updatedAt": "…", "updatedBy": { "id": "speccraft", "kind": "system" }
}
```

| Field | Rule |
| --- | --- |
| `from`, `to` | required; item ID (`ID_PATTERN`, not `LINK`/`CS`) or code ref (`CODE_REF_PATTERN`). At least one side is an item ID. `from !== to` |
| `type` | required; one of `KNOWLEDGE_RELATIONSHIP_TYPES` |
| `status` | required; one of `LINK_STATUSES` |
| `source`, `confidence`, `evidence`, `version`, timestamps, actors | as §2 |
| `rationale` | string 0–2000 |

The service rejects a second non-rejected link with the same `(from, to, type)` (`VALIDATION_FAILED`, rule `unique`, `details.existing` = the ID).

## 5. Change set (`.spec/changesets/CS-0001.json`)

| Field | Rule |
| --- | --- |
| `id`, `version`, timestamps, actors | as §2 |
| `title` | required 1–200 |
| `rationale` | required 1–2000 |
| `status` | required; one of `CHANGESET_STATUSES` |
| `operations` | required array, 1–100 |
| `reviews` | as §2.1 |
| `appliedAt` | ISO timestamp or `null`; non-null only when `status = "applied"` |
| `appliedBy` | actor or `null` |
| `conflicts` | array of `{ target, baseVersion, currentVersion }`; non-empty only when `status = "conflicted"` |

Operation shapes:

| `op` | Fields |
| --- | --- |
| `create` | `item`: full item input without `id`, `version`, timestamps (the ID is assigned on apply) |
| `update` | `target` (item ID), `baseVersion` (integer ≥ 1), `patch` (object of allowed fields, see spec 009 contracts `updateItem`) |
| `deprecate` | `target`, `baseVersion`, `reason` |
| `link` | `link`: `{ from, to, type, evidence, rationale }` |
| `unlink` | `target` (LINK ID), `baseVersion` |

## 6. Audit record (`.spec/audit.jsonl`, one per line)

Written by `DurableAuditLog.append`. The store passes every field except the four chain fields.

```json
{"actor":{"id":"shalin","kind":"human"},"afterVersion":2,"beforeVersion":1,"createdAt":"…","hash":"…","idempotencyKey":null,"operation":"item.transition","previousHash":"…","sequence":7,"summary":"approve REQ-0001","target":"REQ-0001"}
```

| Field | Rule |
| --- | --- |
| `sequence` | set by the log; 1, 2, 3, … |
| `previousHash` | set by the log; previous record's `hash` or `null` |
| `hash` | set by the log; sha256 hex of the record without `hash` (existing `DurableAuditLog` digest) |
| `createdAt` | set by the log (wall clock; not injected) |
| `actor` | required actor |
| `operation` | required; `item.create | item.update | item.transition | item.review | link.create | link.transition | link.remove | changeset.create | changeset.review | changeset.apply | clarification.answer | finding.resolve | evidence.add | import | export | sync | review.run | reverse.run | token.create | token.revoke` (token operations are written by `src/actor-tokens.js`, spec 010 contract §8) |
| `target` | required ID, or `"*"` for bulk operations |
| `beforeVersion`, `afterVersion` | integer or `null` |
| `summary` | string 1–300, no secrets |
| `idempotencyKey` | string or `null` |
| `details` | optional object; for bulk operations `{ created: [...ids], updated: [...ids] }` |

`init` writes no audit record, so a fresh store has an empty log (AC-01).

## 7. `project.json`

```json
{
  "schemaVersion": 1,
  "name": "membership-app",
  "createdAt": "2026-11-27T10:00:00.000Z",
  "counters": { "ACT": 0, "ADR": 0, "API": 0, "CLAR": 0, "CS": 0, "DATA": 0, "ENT": 0, "EVD": 0, "FIND": 0, "LINK": 0, "REQ": 0, "RULE": 0, "TEST": 0, "WF": 0 },
  "settings": { "defaultBudget": 4000, "scan": { "maxFiles": 10000, "maxFileBytes": 512000 } }
}
```

| Field | Rule |
| --- | --- |
| `schemaVersion` | required; must equal `SCHEMA_VERSION` (1), else `STORE_CORRUPT` on read |
| `name` | required 1–100; default is the root folder name |
| `createdAt` | required ISO timestamp |
| `counters` | required; one non-negative integer per prefix in `PREFIXES`; `init` writes all 14 at 0 |
| `settings.defaultBudget` | integer 256–200000, default 4000 |
| `settings.scan.maxFiles` | integer 1–100000, default 10000 |
| `settings.scan.maxFileBytes` | integer 1024–10485760, default 512000 |

Unknown keys under `settings` are kept and not validated, so later specs can add settings without a schema bump.

## 8. `agents.json` (optional)

Shape set by product-scope §6.5, where actors and tokens are defined (decision D-21).

```json
{
  "actors": [
    { "id": "human:shalin", "kind": "human", "tokenHash": "sha256:<64 hex>", "createdAt": "2026-11-27T10:00:00.000Z" },
    { "id": "agent:claude-code", "kind": "agent", "tokenHash": "sha256:<64 hex>", "createdAt": "2026-11-27T10:00:00.000Z", "permissions": ["read", "propose", "review"] }
  ],
  "defaultAgentPermissions": ["read", "propose"]
}
```

| Field | Rule |
| --- | --- |
| `actors` | array, max 100; `id` unique, matches `^(human|agent):[A-Za-z0-9._@-]{1,64}$` |
| `actors[].kind` | `human | agent`; must equal the `id` prefix |
| `actors[].tokenHash` | optional; `^sha256:[0-9a-f]{64}$`; unique across actors. Missing means the actor has no HTTP access |
| `actors[].createdAt` | ISO 8601 UTC |
| `actors[].permissions` | only on `kind: agent`; subset of `read | propose | review`, unique. Missing means `defaultAgentPermissions`. On a human it fails with rule `forbidden` |
| `defaultAgentPermissions` | subset of `read | propose | review`; default `["read", "propose"]` |

Any other permission string (including `approve`) fails with rule `enum`. A key named `token` (plain text) anywhere fails with rule `forbidden`. A missing file means `{ actors: [], defaultAgentPermissions: ["read", "propose"] }`. Humans have every human action; permissions limit agents only.

## 9. Cache (`.spec/.cache/`, gitignored)

Not validated by the schema; any file may be deleted and rebuilt.

| File | Owner spec |
| --- | --- |
| `idempotency.json` | 009 |
| `graph.json`, `scan.json` | 016 |
| `verification.json` | 014 |
| `findings-index.json` | 012 |

### 9.1 Store revision

`storeRevision` tells a cache whether the store changed since it was written. It is `"sha256:" + hex` of the text built like this:

1. List every file under `items/`, `links/` and `changesets/`, plus `project.json`. Paths are relative to `.spec/`, with forward slashes.
2. Sort the paths by code unit order.
3. For each path, add one line `<path>\t<sha256 hex of the file bytes after CRLF → LF>\n`.

`audit.jsonl` and `.cache/` are left out, so reads, audit appends and cache writes do not change the revision. Two stores with the same files give the same revision on any OS.

### 9.2 Content hash

Evidence `contentHash` (§3.11, the evidence fields) is `"sha256:" + hex` of lines `startLine..endLine` of the file, after CRLF → LF, joined with `\n`, with no trailing newline. Spec 009 contract §8 (evidence capture) computes it; the fixture and spec 014 stale checks use the same steps.
