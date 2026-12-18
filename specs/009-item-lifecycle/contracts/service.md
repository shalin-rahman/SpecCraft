# Service contract: `src/spec-service.js`

**Status**: Implemented, 2026-12-16 (methods in §2–§8; §9 methods are stubs)
**Spec**: [../spec.md](../spec.md) | **Plan**: [../plan.md](../plan.md) | **Shapes**: [008 data model](../../008-spec-store/data-model.md)

Every interface (CLI, MCP, HTTP, web UI) calls these methods. None of them reads `.spec/` directly.

## 1. Construction

```js
import { createSpecService } from "./spec-service.js";

const service = createSpecService({
  root,                              // absolute repository path; else TypeError
  clock = () => new Date(),          // used for item timestamps
  actor,                             // { id: string, kind: "human" | "agent" | "system" }
  fetchImpl                          // optional; tests only. Passed to createProviderRouter by reviewSpec --llm (spec 012)
});
```

- `actor` is validated once. A bad actor throws `SpecError VALIDATION_FAILED`, path `actor`.
- `actor.id`: 1–100 characters, no control characters. `actor.kind` in `ACTOR_KINDS`.
- The system actor is `{ id: "speccraft", kind: "system" }` (008 data model §2). Engines (review, reverse, sync) use it.
- `service.actor` and `service.store` are read-only properties. `service.store` is the `createSpecStore` instance; adapters use it only for `paths`.

## 2. Common rules

### 2.1 Mutation options and result

Every mutating method takes `options` last:

```js
{ dryRun = false, idempotencyKey }   // idempotencyKey: optional, ^[A-Za-z0-9._:-]{1,200}$
```

and returns:

```js
{
  result,        // method-specific, below
  writes,        // [{ path: ".spec/items/requirement/REQ-0004.json", action: "create" | "update" | "delete" }]
  auditRecord    // stored audit record, or null for dryRun and for no-op results
}
```

`writes` is in write order. Paths are repository-relative with forward slashes. The project file write for a counter bump is listed (`.spec/project.json`, `update`). The audit log and cache files are not listed.

### 2.2 Order of work in a mutation

1. Validate `options`. Bad key: `VALIDATION_FAILED`, path `options.idempotencyKey`.
2. Check the actor permission for the method (table in §2.4).
3. Enter `store.withLock` (skipped for `dryRun`).
4. Idempotency lookup (skipped for `dryRun`). Hit with the same payload hash: return the stored response. Hit with a different hash: `IDEMPOTENCY_MISMATCH`, `details: { idempotencyKey }`.
5. Read current state, run method checks, build the new files in memory.
6. `dryRun`: return `{ result, writes, auditRecord: null }` with `result` as it would be. For new items the ID is the next counter value; nothing is reserved.
7. Write files in the order listed in `writes`.
8. Append one audit record.
9. Store the idempotency entry if a key was given.
10. Leave the lock and return.

If any step before 7 fails, nothing is written. A failure during 7–8 leaves partial writes; `doctor` reports them (spec 008 FR-009 and §6 below).

### 2.3 Fields every mutation sets on a written item, link or change set

- `version`: previous + 1 (new records: 1). Passed to the store as `expectedVersion` = the version read in step 5.
- `updatedAt`: `clock().toISOString()`. `createdAt` the same on create.
- `updatedBy`: `actor` (`{ id, kind }`). `createdBy` the same on create.
- `history`: push `{ action, actor, at, version, changeset? }`; keep the newest 50.

### 2.4 Permissions

`can(actor, permission, config)` from `src/agent-permissions.js`. Human and system actors always pass. Agents need the listed permission in `.spec/agents.json` (missing file: `read`, `propose`).

| Method | Agent permission | Human-only |
| --- | --- | --- |
| `getProject`, `getItem`, `listItems`, `search`, `getLink`, `listLinks`, `getChangeset`, `listChangesets`, `readAudit`, `doctor` | `read` | no |
| `createItem`, `updateItem`, `createLink`, `createChangeset`, `createClarification`, `addEvidence` | `propose` | no |
| `transition` action `propose` | `propose`, and creator | no |
| `transition` action `rework` | creator | no |
| `transition` actions `approve`, `reject`, `deprecate` | none | yes: `HUMAN_APPROVAL_REQUIRED` |
| `addReview`, `reviewChangeset` | `review` | no |
| `applyChangeset` | none | yes: `HUMAN_APPROVAL_REQUIRED` |
| `answerClarification` | none | yes: `PERMISSION_DENIED` |
| `init` | none | yes: `PERMISSION_DENIED` |
| `removeLink` | `propose`, own `proposed` links only | no |
| `transitionLink` (`approve`, `reject`) | none | yes: `HUMAN_APPROVAL_REQUIRED` |

Permission failures use `PERMISSION_DENIED`, `details: { actor: id, permission }`.

### 2.5 Audit record

`store.appendAudit({ operation, actor, target, beforeVersion, afterVersion, summary, idempotencyKey, details })`, shape in 008 data model §6. `operation` uses only the names in that enum; each method below names its operation. `target` is the main ID. `summary` is a short line such as `"approve REQ-0001"`, never item text.

### 2.6 Idempotency store

- File: `.spec/.cache/idempotency.json` via `store.readCache` and `store.writeCache`.
- Shape: `{ entries: [{ actorId, key, payloadHash, response, at }] }`, newest last, at most 1,000. On overflow drop the oldest.
- `payloadHash` = `"sha256:" + sha256(stableStringify({ method, args }))` where `args` are the method arguments without `options`.
- `response` is the full `{ result, writes, auditRecord }` returned the first time.
- A missing or unreadable cache file is treated as empty (the cache can be deleted at any time).

### 2.7 `async init({ name } = {}, options)`

```js
-> { result: { created: boolean, project }, writes, auditRecord: null }
```

Calls `store.init({ name })` (spec 008 FR-001). `name` defaults to the root folder name. A second call changes nothing and returns `created: false`, `writes: []`; it is not an error. No audit record (008 data model §6). `dryRun` returns the writes `init` would make. Human or system actor only; an agent gets `PERMISSION_DENIED`, `details: { actor, permission: "init" }`. `idempotencyKey` is accepted and ignored, because `init` is idempotent by itself.

## 3. Read methods

All need `read` for agents. None takes the lock or writes.

### `async getProject()`

```js
-> {
  project,                                          // project.json content
  counts: { byType: { requirement: 3, ... }, byStatus: { approved: 9, ... } },
  links: { total, byStatus },
  changesets: { open, conflicted },
  agents: { actors: [{ id, kind, permissions? }], defaultAgentPermissions }  // loadAgents result without tokenHash
}
```

Errors: `STORE_NOT_INITIALIZED`, `STORE_CORRUPT`.

### `async getItem(id, { type } = {})`

```js
-> { item, links: { outgoing: [link], incoming: [link] } }
```

- `id` must match `ID_PATTERN` for an item prefix; else `VALIDATION_FAILED`, path `id`.
- `type` given and not equal to `typeForId(id)`: `NOT_FOUND`, `details: { id, type }`.
- Links include all statuses. Sorted by link ID.

Errors: `VALIDATION_FAILED`, `NOT_FOUND`, `STORE_CORRUPT`.

### `async listItems({ type, status, source, tag, limit = 100, cursor } = {})`

```js
-> { items: [item], nextCursor: string | null }
```

- Filters as `store.listItems`. `limit` 1–500; `cursor` is the last ID of the previous page; items sorted by `compareIds`.
- `status` may be a single value or an array.
- Without `status`, `source` and `tag`, the page is chosen from the file names (`store.listItemIds`) and only its records are read (spec 022, 2026-12-17). File names are checked for the whole store, so a bad name or a wrong type folder still fails with `STORE_CORRUPT`. A record whose content is corrupt fails the call only when it is on the page. With any of those filters, every record is read, as before. `doctor` checks every record.

### `async search({ q, type, status, limit = 20 })`

```js
-> { results: [{ id, type, status, title, score, snippet }] }
```

- `q`: 1–200 characters after trim; else `VALIDATION_FAILED`, path `q`.
- Match is case-insensitive substring on `title` (score 2), `statement` (1), each tag (1). Scores add.
- `snippet`: up to 160 characters of `statement` around the first hit, redacted.
- Without a `status` filter, `deprecated` and `rejected` items are left out.
- Sort by score descending, then `compareIds`. `limit` 1–100.

### `async getLink(id)`

`-> { link }`. `id` must match `ID_PATTERN` with prefix `LINK`; else `VALIDATION_FAILED`, path `id`. Errors: `VALIDATION_FAILED`, `NOT_FOUND`, `STORE_CORRUPT`. Used by the `spec-item-get` MCP tool (spec 011).

### `async listLinks({ from, to, type, status } = {})`

`-> { links: [link] }`, sorted by link ID.

### `async getChangeset(id)` / `async listChangesets({ status } = {})`

`-> { changeset }` / `-> { changesets: [changeset] }`. Errors: `NOT_FOUND`.

### `async readAudit({ since, target, limit = 100 } = {})`

`-> { records: [record], verified: boolean }`. `verified` is `store.verifyAudit().ok`.

### `async doctor()`

```js
-> { ok: boolean, checks: [{ name, ok, level?, message, details }] }
```

Runs every check below and never throws for a failed check. `ok` is `true` when every check is `ok` or has `level: "warning"`.

| `name` | Fails when | `details` |
| --- | --- | --- |
| `node-version` | `process.versions.node` major < 22 (D-25) | `{ found }` |
| `store-initialized` | `project.json` missing | `{}`; other checks are skipped and reported `ok: false`, message "skipped: store not initialized" |
| `files-valid` | Any item, link, change set, project or agents file fails to parse or validate | `{ errors: [{ path, code, details }] }` |
| `audit-chain` | `verifyAudit()` not ok | `{ brokenAt, reason }` |
| `references` | Evidence IDs, link endpoints (item IDs only), clarification targets or change set targets that do not exist | `{ missing: [{ from, ref }] }` |
| `counters` | A counter is lower than the largest ID in use for its prefix | `{ counters: [{ prefix, counter, maxInUse }] }` |
| `lock` | `.spec/.lock` exists and is older than 10 minutes | `{ ageMs }` |
| `changesets` | An `open` change set whose ID appears in a target item's `history` (partially applied) | `{ ids }` |
| `tokens` | Warning only (`level: "warning"`, spec 026): an HTTP token has expired, expires within 14 days, or has no `tokenExpiresAt`. `ok: true` with message `skipped: agents.json unreadable` when `files-valid` already reports that file | `{ expired, expiringSoon, noExpiry }`, actor IDs |

The CLI maps a failed `files-valid`, `audit-chain`, `references`, `counters` or `changesets` to exit 7 and a failed `node-version` or `lock` to exit 1 (spec 010).

## 4. Item mutations

### `async createItem(input, options)`

```js
input = {
  type,                // ITEM_TYPES
  title, statement,    // as data model §2
  tags = [], evidence = [], confidence,
  source,              // optional, rules below
  ...typeFields        // data model §3 for the type
}
-> result: { item }
```

- Not allowed in `input`: `id`, `status`, `version`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`, `history`, `reviews`. Present: `VALIDATION_FAILED`, rule `consistency`.
- `type: "clarification"` or `"evidence"`: `VALIDATION_FAILED`, path `type`, message "use createClarification" or "use addEvidence".
- `type: "finding"`: `VALIDATION_FAILED`, path `type`, message "findings are created by review and sync" (spec 012).
- Source rules:
  - human: default `human`; `imported` allowed; others `VALIDATION_FAILED`, path `source`.
  - agent: default `inferred`; `imported` allowed; others `VALIDATION_FAILED`.
  - system: required, any value in `SOURCES`.
- `confidence`: default `1` for source `human`, `0.5` otherwise. For an agent actor it is capped at `0.8`; for `inferred` from any actor at `0.6` (product scope §9).
- Status: `initialStatus({ source, actor })`.
- Cross-file checks (FR-021): each `evidence` ID exists (`NOT_FOUND`, `details.id`); API uniqueness (`VALIDATION_FAILED`, rule `unique`, `details.existing`).
- Writes: `.spec/project.json` (update), item file (create).
- Audit: `item.create`, `beforeVersion: null`, `afterVersion: 1`.

### `async updateItem(id, patch, options)`

```js
patch = { title?, statement?, tags?, evidence?, confidence?, ...typeFields }
-> result: { item, changeset: null }          // in-place update
-> result: { item, changeset }                // approved item: item unchanged, changeset open
```

- `id` with prefix `FIND`: `VALIDATION_FAILED`, path `id`, message "use resolveFinding" (spec 012).
- `patch` empty: `VALIDATION_FAILED`, rule `required`, path `patch`.
- Read-only keys (`id`, `type`, `status`, `version`, `source`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`, `history`, `reviews`): `VALIDATION_FAILED`, rule `consistency`, message "read-only field; use transition".
- `tags` and `evidence` replace the whole array.
- On evidence items, `kind`, `locator`, `excerpt`, `contentHash` and `capturedAt` are also read-only (`consistency`): changing them would detach the item from its content hash. Add new evidence instead.
- By status:
  - `draft`, `proposed`: merge, validate the merged item, write. Agent must be the creator (`PERMISSION_DENIED`). History action `update`. Audit `item.update`.
  - `approved`: build change set `{ title: "Update " + id, rationale: options.rationale ?? "Edit of approved item", operations: [{ op: "update", target: id, baseVersion: item.version, patch }] }` and call the same code as `createChangeset`. Audit `changeset.create`. `writes` lists the project file and the change set file only.
  - `deprecated`, `rejected`: `INVALID_TRANSITION`, `details: { id, status, action: "update" }`.
- `options.rationale` (string, optional) is accepted only by `updateItem`, for the change set rationale.
- `options.expectedVersion` (integer ≥ 1, optional, added by spec 011 on 2026-12-16): when given and not equal to the stored version, `VERSION_CONFLICT` with `details: { target, baseVersion, currentVersion }`, nothing written. Omitted means no caller check. The MCP tool `spec-item-update` and `PATCH /api/items/:id` always pass it.

### `async transition(id, { action, rationale, evidence = [] }, options)`

```js
-> result: { item }
```

Check order (first failure wins; nothing written):

1. `action` in `ACTIONS`; else `VALIDATION_FAILED`, path `action`. An `id` with prefix `FIND`: `VALIDATION_FAILED`, path `id`, message "use resolveFinding" (spec 012).
2. Actor rule that needs no item (§2.4): `HUMAN_APPROVAL_REQUIRED` for a non-human `approve`, `reject` or `deprecate`; `PERMISSION_DENIED` for an agent without `propose` on `propose`. This runs before the existence check, so an agent approving an ID that does not exist gets `HUMAN_APPROVAL_REQUIRED` (owner decision, 2026-11-27).
3. Item exists: `NOT_FOUND`.
4. Creator rule for agent `propose` and `rework` (§2.4): `PERMISSION_DENIED`.
5. `canTransition(item.status, action)`: `INVALID_TRANSITION`.
6. Each ID in `evidence` exists: `NOT_FOUND`, `details.id`.
7. `approve` on a non-evidence item: merged evidence has at least one non-rejected item: `EVIDENCE_REQUIRED`.
8. Rationale for `approve`, `reject`, `deprecate`: `RATIONALE_REQUIRED`.

Effects: `applyTransition` returns the new item; merged `evidence` is stored (deduplicated, order kept). Approve and reject append a review `{ reviewer: actor, verdict: "approve" | "reject", comment: rationale, at, advisory: false }`. Rework clears nothing; reviews stay.

Audit: `item.transition`, `summary: "<action> <id>"`, `details: { action, from, to, rationale }`.

### `async addReview(id, { verdict, comment }, options)`

```js
verdict: "approve" | "request-changes" | "comment"
comment: string, 1–2000 characters
-> result: { item, review }
```

- Agent needs `review` (`PERMISSION_DENIED`).
- Non-human actor equal to `item.createdBy.id`, or found in `item.history` with action `propose`: `SELF_REVIEW_FORBIDDEN`, `details: { id, actor }`.
- `item.status` must be `draft` or `proposed` for agents; humans may review any status. Else `INVALID_TRANSITION`.
- `advisory: actor.kind !== "human"`. Status unchanged. Version + 1. History action `review`.
- Audit: `item.review`, `details: { verdict }`.

## 5. Links

### `async createLink({ from, to, type, evidence = [], rationale }, options)`

```js
-> result: { link }
```

- `type` in `KNOWLEDGE_RELATIONSHIP_TYPES`; shape per data model §4.
- Endpoints that match `ID_PATTERN` for an item prefix must exist (`NOT_FOUND`, `details.id`). Code refs (`CODE_REF_PATTERN`) are not checked here; spec 016 resolves them.
- Duplicate non-rejected `(from, to, type)`: `VALIDATION_FAILED`, rule `unique`, `details.existing`.
- Status: human with at least one existing non-rejected evidence ID and a non-empty rationale: `approved`. Otherwise `proposed`. Agent and system: always `proposed`.
- Writes: project file, link file. Audit: `link.create`.

### `async transitionLink(id, { action, rationale, evidence = [] }, options)`

- `action`: `approve` (from `proposed`) or `reject` (from `proposed`). Human only. Same rationale and evidence checks as item approve. Audit `link.transition`, `details: { action }`.

### `async removeLink(id, options)`

- Human: any link. Agent: only a `proposed` link it created; else `PERMISSION_DENIED`.
- Writes: link file (delete). Audit: `link.remove`, `afterVersion: null`.
- Returns `{ link }` (the removed link).

## 6. Change sets

### `async createChangeset({ title, rationale, operations }, options)`

```js
operations: [
  { op: "create", item: { type, title, statement, ...typeFields, evidence } },
  { op: "update", target, baseVersion, patch },
  { op: "deprecate", target, baseVersion, reason },
  { op: "link", link: { from, to, type, evidence, rationale } },
  { op: "unlink", target: "LINK-0004", baseVersion }
]
-> result: { changeset }
```

- `title` 1–200, `rationale` non-empty (`RATIONALE_REQUIRED`), `operations` 1–100.
- Each `target` exists (`NOT_FOUND`). `baseVersion` equal to the current version, else `VERSION_CONFLICT`, `details: { target, baseVersion, currentVersion }`.
- `update` targets must be `approved` or `draft`/`proposed`; `deprecate` targets must be `approved`. Else `INVALID_TRANSITION`.
- A target may appear in one operation only (`VALIDATION_FAILED`, rule `unique`).
- `create` items are checked against the item schema, and `create` and `link` evidence IDs must exist. Link endpoints and the "at least one evidence" rule are checked at apply, so a `link` operation may name an item created by an earlier `create` operation in the same change set by the ID it will get.
- Status `open`. Writes: project file, change set file. Audit: `changeset.create`.

### `async reviewChangeset(id, { verdict, comment }, options)`

```js
-> result: { changeset, review }
```

- `verdict`: `approve`, `request-changes`, `reject`, `comment`. Change set must be `open` (`INVALID_TRANSITION`).
- Agent: needs `review`; creator gets `SELF_REVIEW_FORBIDDEN`; `reject` is human-only (`HUMAN_APPROVAL_REQUIRED`).
- Human `reject` needs a comment (`RATIONALE_REQUIRED`) and sets status `rejected`. Other verdicts only add a review.
- Audit: `changeset.review`, `details: { verdict }` (also for a human reject).

### `async applyChangeset(id, options)`

```js
-> result: { changeset, created: [id], updated: [id], removed: [id] }
```

1. Human only (`HUMAN_APPROVAL_REQUIRED`). Status `open` (`INVALID_TRANSITION`).
2. Version check for every `target`. Any moved:
   - write the change set with status `conflicted` and `conflicts: [{ target, baseVersion, currentVersion }]`;
   - append audit `changeset.apply`, `details: { outcome: "conflicted", conflicts }`;
   - throw `VERSION_CONFLICT`, `details: { id, conflicts }`.
   Under `dryRun`, skip the writes and throw the same error.
3. Validate every operation: create and link ops need at least one existing non-rejected evidence ID (`EVIDENCE_REQUIRED`, `details.operation` = index); merged update results pass `validateItem`.
4. Apply in order. History entries carry `changeset: id` and action `changeset-apply`.
   - `create`: new ID, `status: "approved"`, source `human` if the change set creator is human, else `inferred`, plus an approve review with the change set rationale.
   - `update`: merge patch, version + 1.
   - `deprecate`: status `deprecated`.
   - `link`: new link, `approved`.
   - `unlink`: delete the link file.
5. Write the change set: `status: "applied"`, `appliedBy`, `appliedAt`.
6. One audit record: `changeset.apply`, `target` the change set ID, `details: { outcome: "applied", created, updated, removed }`.

## 7. Clarifications

### `async createClarification({ target, question, tags = [] }, options)`

- `target` item exists (`NOT_FOUND`). `question` 1–2000.
- Item: `type: "clarification"`, `title` = first 80 characters of `question` (cut at the last space if one exists after character 40), `statement: question`, `state: "open"`, status from `initialStatus`.
- Audit: `item.create`.

### `async answerClarification(id, { answer }, options)`

- Human only (`PERMISSION_DENIED`). `state` must be `open` (`INVALID_TRANSITION`). `answer` 1–2000 (the stored schema limit in the 008 data model).
- Sets `answer`, `state: "answered"`, `answeredBy: actor`, `answeredAt`. Version + 1. History action `update`.
- Audit: `clarification.answer`.

Withdraw: `updateItem(id, { state: "withdrawn" })` by the creator or a human, only from `open`; any other `state` change through `updateItem` is `VALIDATION_FAILED`, rule `consistency`.

## 8. Evidence

### `async addEvidence(input, options)`

```js
input = {
  kind,       // "code" | "test" | "doc" | "human-note" | "llm" (008 data model §3.11)
  locator,    // { path, startLine, endLine, symbol?, url? }
  excerpt,    // human-note and llm: required, 1–2000 characters. code, test, doc: ignored; built from the file
  model,      // llm only; optional string, 1–100 characters. The item schema has no model field, so it is recorded in the audit record's details
  attachTo    // optional item ID
}
-> result: { item, deduplicated: boolean }
```

For `code`, `test`, `doc` (`locator.path`, `startLine` and `endLine` required, else `VALIDATION_FAILED`, rule `required`):

1. `resolveInsideRoot(root, locator.path, { mustExist: true })`: `PATH_OUTSIDE_ROOT` or `NOT_FOUND`.
2. File size above `project.settings.scan.maxFileBytes`: `PAYLOAD_TOO_LARGE`, `details: { path, size, limit }`.
3. Read as UTF-8, replace `\r\n` with `\n`, split on `\n`.
4. `startLine` ≥ 1, `endLine` ≥ `startLine`, `endLine` ≤ line count; else `VALIDATION_FAILED`, rule `min` or `max`.
5. `located` = lines `startLine..endLine` joined with `\n`. `contentHash` = `"sha256:" + hex`.
6. `excerpt` = `redactSecrets(located)`, cut to 500 characters.
7. Dedup (FR-024): same `kind`, `locator.path`, lines and `contentHash`, not `rejected` → return it, `deduplicated: true`, `writes: []`, `auditRecord: null`.

Steps 1–7 live in an internal helper `ctx.captureEvidence({ kind, path, startLine, endLine, symbol })` that returns `{ item, deduplicated }` without taking the lock or writing the audit record. `addEvidence` calls it inside its own lock. Engines (review 012, reverse 013, sync 014) call it inside their run's lock and write the evidence with their other files.

For `human-note` and `llm`: `locator` fields are optional. `locator.url`, if given, must start with `http://` or `https://` (else `VALIDATION_FAILED`, rule `pattern`). `excerpt` = `redactSecrets(input.excerpt)` cut to 500 characters. No `contentHash` unless `locator.path` is set, in which case steps 1–5 above run.

Kind rules:

- `human-note`: human actor only. An agent gets `PERMISSION_DENIED`, `details: { actor, permission: "human-note" }`. The MCP schema leaves it out of the enum (spec 011).
- `llm`: source `inferred`, status `proposed`, confidence 0.6, for every actor.

For all kinds: `title` = `"<kind>: <path>:<start>-<end>"` when `locator.path` is set, else `"<kind>: " + first 60 characters of the redacted excerpt`. `statement` = `excerpt`. `capturedAt` = clock. Status: human `approved`, else `proposed` (`llm` always `proposed`).

`attachTo`: the service appends the new EVD ID to that item's `evidence` array in the same lock and the same audit record. The item must be `draft` or `proposed`, else `INVALID_TRANSITION`, `details: { id, status, action: "attach-evidence" }`. An agent may attach only to an item it created (`PERMISSION_DENIED`). A deduplicated record is attached the same way. `writes` then lists the evidence file (if new) and the item file.

Audit: `evidence.add`, `details: { kind }`.

## 9. Methods owned by later specs

Listed so adapters can be planned. Signature and top-level result only. **The owner spec's contract wins** where it differs.

| Method | Owner | Result |
| --- | --- | --- |
| `reviewSpec({ paths, ids, llm = false }, options)` | 012 ([data model](../../012-spec-review-findings/data-model.md)) | `{ result: ReviewRunResult, writes, auditRecord }` |
| `listFindings({ state, severity, category, target, limit, cursor } = {})` | 012 | `{ findings, counts, nextCursor }` |
| `resolveFinding(id, { resolution, rationale }, options)` | 012 | `{ result: { item }, writes, auditRecord }` |
| `reverse({ paths, kinds }, options)` | 013 | `{ result: { candidates, evidence, links, skipped }, writes, auditRecord }` |
| `sync({ paths, full = false, dryRun = false, idempotencyKey })` | 014, 016 | `{ result: SyncReport, writes, auditRecord }` |
| `verify({ failOn = "high" })` | 014 | `{ report, failOn, failed, worst }`, no audit record |
| `impact({ id } \| { paths } \| { changed: true })` | 016 | `ImpactReport` |
| `trace(id, { depth = 3 } = {})` | 016 | `TraceResult` |
| `buildContext({ target, task = null, budget })` | 015 | `Manifest` |
| `exportSpeckit({ out, ids, force, dryRun, idempotencyKey })`, `generateAgentFiles({ targets, dryRun, idempotencyKey })` | 017 | `{ result, writes, auditRecord }` |
| `importSpeckit({ from, dryRun, idempotencyKey })` | 017 | `{ result, writes, auditRecord }` |

`sync` and the 017 methods take `dryRun` and `idempotencyKey` inside their one argument, as their owner specs define. Adapters pass them there.

## 10. MCP tool mapping (reference for spec 011)

Tool names are kebab-case (decision D-18).

| MCP tool | Service call |
| --- | --- |
| `spec-project-get` | `getProject()` |
| `spec-search` | `search(args)` |
| `spec-requirement-get` | `getItem(id, { type: "requirement" })` |
| `spec-item-get` | `getItem(id)` |
| `spec-item-list` | `listItems(args)` |
| `spec-trace` | `trace(id, args)` |
| `spec-impact` | `impact(args)` |
| `spec-context-build` | `buildContext(args)` |
| `spec-findings-list` | `listFindings(args)` |
| `spec-changeset-get` | `getChangeset(id)` |
| `spec-item-propose` | `createItem(args, options)` |
| `spec-item-update` | `updateItem(id, patch, options)` |
| `spec-link-propose` | `createLink(args, options)` |
| `spec-changeset-create` | `createChangeset(args, options)` |
| `spec-review-add` | `addReview` for an item ID, `reviewChangeset` for a `CS-` ID |
| `spec-clarification-ask` | `createClarification(args, options)` |
| `spec-evidence-add` | `addEvidence(args, options)` |
| `spec-review-run` | `reviewSpec(args, options)` |
| `spec-sync-run` | `sync(options)` |

No MCP tool maps to `transition` with `approve`, `reject` or `deprecate`, `applyChangeset`, `answerClarification` or `transitionLink`. MCP actors are agents, so those calls would fail anyway.
