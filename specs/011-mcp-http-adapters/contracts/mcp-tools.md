# Contract: MCP tools

**Status**: Implemented 2026-12-16. Changes made during implementation are listed in [tasks.md](../tasks.md), "Analysis" and "Status"
**Owner module**: `src/mcp-tools.js` (definitions), `src/mcp-server.js` (protocol)
**Protocol**: MCP `2025-06-18`, JSON-RPC 2.0, newline-delimited JSON on stdio

## 1. Protocol messages

| Method | Kind | Before `initialize` | Reply |
|---|---|---|---|
| `initialize` | request | allowed | `{ protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "speccraft", title: "SpecCraft", version }, instructions }` |
| `notifications/initialized` | notification | allowed | none |
| `ping` | request | allowed | `{}` |
| `tools/list` | request | `-32002` | `{ tools: [{ name, title, description, inputSchema, annotations }] }` |
| `tools/call` | request | `-32002` | `{ content: [{ type: "text", text }], structuredContent, isError }` |
| any other request | request | `-32002` | `-32601 Method not found` |
| any other notification | notification | ignored | none |

JSON-RPC error codes:

| Code | When |
|---|---|
| `-32700` | Line is not valid JSON. `id: null` |
| `-32600` | Not an object, `jsonrpc !== "2.0"`, batch array, or line over 1,000,000 bytes (`data: { code: "PAYLOAD_TOO_LARGE" }`) |
| `-32601` | Unknown method |
| `-32602` | Unknown tool name, or `params.name` missing |
| `-32002` | Request other than `initialize` and `ping` before `initialize` |

Tool errors are not JSON-RPC errors. They are tool results with `isError: true` and `structuredContent = { error: { code, message, details } }`, using the codes in product scope section 6.8.

## 2. Shared rules

- Actor: `{ kind: "agent", id: SPECCRAFT_AGENT_ID || clientInfo.name || "unknown-agent" }`.
- Permission check: the service checks it (spec 009, `src/agent-permissions.js`). The `permission` column below is what the service requires for that method when the actor is an agent. The adapter does not check permissions itself.
- `structuredContent` is the service return value, unchanged, except where a row says "wrapped".
- `content[0].text` is `stableStringify(structuredContent)`.
- Input schemas use `additionalProperties: false` at the top level. Extra keys fail with `VALIDATION_FAILED`.
- Every mutation tool accepts the two shared properties below. They are passed to the service as `{ dryRun, idempotencyKey }` and are not part of the service payload.

```json
{
  "dryRun": { "type": "boolean" },
  "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
}
```

Shared sub-schemas (written once in `src/mcp-tools.js` and reused):

```json
{
  "ItemId": { "type": "string", "pattern": "^(REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND)-(\\d{4,})$" },
  "AnyId": { "type": "string", "pattern": "^(REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND|LINK|CS)-(\\d{4,})$" },
  "Endpoint": { "type": "string", "pattern": "^((REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND)-\\d{4,}|code:[^\\s#]+(#[A-Za-z0-9_$.<>-]+)?)$" },
  "RepoPath": { "type": "string", "minLength": 1, "maxLength": 500 },
  "ItemType": { "type": "string", "enum": ["requirement", "rule", "workflow", "entity", "actor", "api", "data-contract", "test-spec", "decision", "clarification", "evidence", "finding"] },
  "Status": { "type": "string", "enum": ["draft", "proposed", "approved", "deprecated", "rejected"] },
  "Source": { "type": "string", "enum": ["human", "imported", "inferred", "reverse-engineered"] },
  "Severity": { "type": "string", "enum": ["info", "low", "medium", "high", "critical"] }
}
```

`RepoPath` is checked against the root by the service (`resolveInsideRoot`), which throws `PATH_OUTSIDE_ROOT`.

## 3. Tool summary

| # | Tool | Service method | Permission | readOnlyHint | idempotentHint |
|---|---|---|---|---|---|
| 1 | `spec-project-get` | `getProject()` | read | true | true |
| 2 | `spec-search` | `search({ q, type, status, limit })` | read | true | true |
| 3 | `spec-requirement-get` | `getItem(id)` (wrapped, type checked) | read | true | true |
| 4 | `spec-item-get` | `getItem(id)` (wrapped) | read | true | true |
| 5 | `spec-item-list` | `listItems({ type, status, source, tag })` | read | true | true |
| 6 | `spec-trace` | `trace(id, { depth })` | read | true | true |
| 7 | `spec-impact` | `impact({ id })` or `impact({ paths })` | read | true | true |
| 8 | `spec-context-build` | `buildContext({ target, task, budget })` | read | true | true |
| 9 | `spec-findings-list` | `listFindings({ state, severity, category, target })` | read | true | true |
| 10 | `spec-changeset-get` | `getChangeset(id)` | read | true | true |
| 11 | `spec-item-propose` | `createItem(input)` | propose | false | false |
| 12 | `spec-item-update` | `updateItem(id, patch, { expectedVersion })` | propose | false | false |
| 13 | `spec-link-propose` | `createLink(input)` | propose | false | false |
| 14 | `spec-changeset-create` | `createChangeset(input)` | propose | false | false |
| 15 | `spec-review-add` | `addReview(id, …)` or `reviewChangeset(id, …)` | review | false | false |
| 16 | `spec-clarification-ask` | `createClarification({ target, question })` | propose | false | false |
| 17 | `spec-evidence-add` | `addEvidence(input)` | propose | false | false |
| 18 | `spec-review-run` | `reviewSpec({ paths, ids, llm })` | propose | false | true |
| 19 | `spec-sync-run` | `sync({ paths, full })` | propose | false | true |

All tools set `destructiveHint: false` and `openWorldHint: false`. No tool calls `transition` with `approve`, `applyChangeset`, `resolveFinding`, `answerClarification`, `removeLink`, `init`, `reverse`, `importSpeckit`, `exportSpeckit` or `generateAgentFiles`. Those stay on the CLI and HTTP.

## 4. Tools

### 4.1 `spec-project-get`

- Title: `Get project`. Description: `Return project name, schema version, item counts by type and status, and store settings.`
- Input: `{ "type": "object", "properties": {}, "additionalProperties": false }`
- Output: `getProject()` result, `{ name, schemaVersion, createdAt, counts: { <type>: { <status>: n } }, settings }`.

### 4.2 `spec-search`

- Title: `Search spec items`. Description: `Search item titles, statements and tags. Approved items rank first.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "q": { "type": "string", "minLength": 1, "maxLength": 500 },
    "type": { "$ref": "ItemType" },
    "status": { "$ref": "Status" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
  },
  "required": ["q"],
  "additionalProperties": false
}
```

- `limit` default 20 (set by the adapter when absent).
- Output: `{ results: [{ id, type, title, status, score, snippet }] }` (009 contract, `search`).

`$ref` here means the shared sub-schema is inlined when the definitions are built. `json-schema-lite` does not resolve `$ref`.

### 4.3 `spec-requirement-get`

- Title: `Get requirement`. Description: `Return one requirement with its links, evidence IDs and verification state.`
- Input: `{ "type": "object", "properties": { "id": { "type": "string", "pattern": "^REQ-\\d{4,}$" } }, "required": ["id"], "additionalProperties": false }`
- Call: `item = await service.getItem(id)`.
- Output (wrapped): `{ item }`. `item` is the getItem result: the stored item plus derived `links` and `verification`.
- Errors: missing → `NOT_FOUND`.

### 4.4 `spec-item-get`

- Title: `Get item`. Description: `Return any item, link or change set by ID.`
- Input: `{ "type": "object", "properties": { "id": { "$ref": "AnyId" } }, "required": ["id"], "additionalProperties": false }`
- Call: `LINK-` IDs → `service.getLink(id)` (spec 009 service contract), which throws `NOT_FOUND` if missing. `CS-` IDs → `service.getChangeset(id)`. Others → `service.getItem(id)`.
- Output (wrapped): `{ item }`.

### 4.5 `spec-item-list`

- Title: `List items`. Description: `List items filtered by type, status, source or tag. Sorted by ID.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "type": { "$ref": "ItemType" },
    "status": { "$ref": "Status" },
    "source": { "$ref": "Source" },
    "tag": { "type": "string", "pattern": "^[a-z0-9][a-z0-9-]{0,39}$" }
  },
  "additionalProperties": false
}
```

- Output: `{ items: [{ id, type, title, status, source, confidence, version, tags }] }`.

### 4.6 `spec-trace`

- Title: `Trace item`. Description: `Follow links from an item to related items, code and tests.`
- Input: `{ "type": "object", "properties": { "id": { "$ref": "ItemId" }, "depth": { "type": "integer", "minimum": 1, "maximum": 8 } }, "required": ["id"], "additionalProperties": false }`
- `depth` 1 to 8, default 3 (spec 016 FR-010, the trace rule).
- Output: the trace result from spec 016 data model, "Trace result": `{ schemaVersion, id, depth, truncatedDepth, nodes: [{ id, type, status, distance, path }] }`.

### 4.7 `spec-impact`

- Title: `Change impact`. Description: `List items, code and tests that may be affected by a change to an item or to file paths.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "id": { "$ref": "ItemId" },
    "paths": { "type": "array", "items": { "$ref": "RepoPath" }, "maxItems": 200 }
  },
  "additionalProperties": false
}
```

- Exactly one of `id` and `paths` is required. Both or neither → `VALIDATION_FAILED`, `details.fields: [{ path: "/", rule: "consistency", message: "Give exactly one of id or paths" }]`.
- Output: the impact report from spec 016 data model, "Impact report": `{ schemaVersion, source, storeRevision, codeRevision, truncatedDepth, changedCode, affected, links, tests, changesets, summary, message }`.

### 4.8 `spec-context-build`

- Title: `Build context`. Description: `Compile approved requirements, rules, open conflicts and evidence for a task within a token budget.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "target": { "type": "string", "minLength": 1, "maxLength": 500 },
    "task": { "type": "string", "maxLength": 2000 },
    "budget": { "type": "integer", "minimum": 256, "maximum": 200000 }
  },
  "required": ["target"],
  "additionalProperties": false
}
```

- `target` is an item ID, a `code:` ref or a repository path. `budget` default is `project.settings.defaultBudget` (the service applies it).
- Output: the manifest from spec 015 data model, "Manifest": `{ schemaVersion, target, task, budget, usableBudget, estimatedTokens, estimator, storeRevision, codeRevision, verification, truncatedDepth, sections, included, dropped, rendered }`. Open conflicts are in `sections.conflicts`.
- Errors: `BUDGET_TOO_SMALL`.

### 4.9 `spec-findings-list`

- Title: `List findings`. Description: `List review and sync findings by state, severity or target.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "state": { "type": "string", "enum": ["open", "resolved", "all"] },
    "severity": { "$ref": "Severity" },
    "category": { "type": "string", "minLength": 1, "maxLength": 60 },
    "target": { "type": "string", "minLength": 1, "maxLength": 500 }
  },
  "additionalProperties": false
}
```

- `state` default `open`. `severity` means "at or above". Filters are defined in spec 012 data model §7, where `listFindings` is specified.
- Output: `{ findings: [FindingItem], counts: { info, low, medium, high, critical } }`.

### 4.10 `spec-changeset-get`

- Title: `Get change set`. Description: `Return a change set with its operations, reviews and conflicts.`
- Input: `{ "type": "object", "properties": { "id": { "type": "string", "pattern": "^CS-\\d{4,}$" } }, "required": ["id"], "additionalProperties": false }`
- Output: the stored change set.

### 4.11 `spec-item-propose`

- Title: `Propose item`. Description: `Create a new item as proposed. A human must approve it.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "type": { "type": "string", "enum": ["requirement", "rule", "workflow", "entity", "actor", "api", "data-contract", "test-spec", "decision"] },
    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
    "statement": { "type": "string", "minLength": 1, "maxLength": 4000 },
    "fields": { "type": "object" },
    "tags": { "type": "array", "items": { "type": "string", "pattern": "^[a-z0-9][a-z0-9-]{0,39}$" }, "maxItems": 20 },
    "evidence": { "type": "array", "items": { "type": "string", "pattern": "^EVD-\\d{4,}$" }, "maxItems": 100 },
    "confidence": { "type": "number", "minimum": 0, "maximum": 0.8 },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "required": ["type", "title", "statement"],
  "additionalProperties": false
}
```

- `fields` holds the type-specific fields from spec 008 data model section 3. The service validates them.
- Call: `service.createItem({ type, title, statement, ...fields, tags, evidence, confidence: confidence ?? 0.5, source: "inferred" }, { dryRun, idempotencyKey })`. The service sets `status: "proposed"` because source is not `human`.
- `clarification`, `evidence` and `finding` are not allowed here. They have their own tools or are created by engines.
- Output: `{ result: { item }, writes, auditRecord }` (009 contract, `createItem`).

### 4.12 `spec-item-update`

- Title: `Update item`. Description: `Change fields of an item. On an approved item this opens a change set instead.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "id": { "$ref": "ItemId" },
    "patch": { "type": "object" },
    "expectedVersion": { "type": "integer", "minimum": 1 },
    "rationale": { "type": "string", "maxLength": 2000 },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "required": ["id", "patch", "expectedVersion"],
  "additionalProperties": false
}
```

- Call: `service.updateItem(id, patch, { expectedVersion, rationale, dryRun, idempotencyKey })`.
- Output: `{ result: { item } | { changeset }, writes, auditRecord }`. A `changeset` result means the item was approved and is unchanged.
- Errors: `VERSION_CONFLICT`, `VALIDATION_FAILED`, `INVALID_TRANSITION` (deprecated or rejected item).

### 4.13 `spec-link-propose`

- Title: `Propose link`. Description: `Propose a trace link between items, or between an item and code.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "from": { "$ref": "Endpoint" },
    "to": { "$ref": "Endpoint" },
    "type": { "type": "string", "minLength": 1, "maxLength": 60 },
    "evidence": { "type": "array", "items": { "type": "string", "pattern": "^EVD-\\d{4,}$" }, "maxItems": 100 },
    "rationale": { "type": "string", "maxLength": 2000 },
    "confidence": { "type": "number", "minimum": 0, "maximum": 0.8 },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "required": ["from", "to", "type"],
  "additionalProperties": false
}
```

- `type` is checked by the service against `KNOWLEDGE_RELATIONSHIP_TYPES`.
- Call: `service.createLink({ from, to, type, evidence, rationale, confidence: confidence ?? 0.5, source: "inferred" }, { dryRun, idempotencyKey })`. Status is `proposed`.
- Output: `{ result: link, writes, auditRecord }`.

### 4.14 `spec-changeset-create`

- Title: `Create change set`. Description: `Group item creates, updates, deprecations and link changes for one human review.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
    "rationale": { "type": "string", "minLength": 1, "maxLength": 2000 },
    "operations": { "type": "array", "items": { "type": "object" }, "minItems": 1, "maxItems": 100 },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "required": ["title", "rationale", "operations"],
  "additionalProperties": false
}
```

- Operation shapes are in spec 008 data model section 5. The service validates them.
- Output: `{ result: changeset, writes, auditRecord }`, `changeset.status = "open"`.

### 4.15 `spec-review-add`

- Title: `Add review`. Description: `Record an advisory review on an item or change set that another actor proposed.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "target": { "type": "string", "pattern": "^((REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND)|CS)-\\d{4,}$" },
    "verdict": { "type": "string", "enum": ["approve", "request-changes", "comment"] },
    "comment": { "type": "string", "minLength": 1, "maxLength": 2000 },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "required": ["target", "verdict", "comment"],
  "additionalProperties": false
}
```

- Verdicts match 009 contract, `addReview`. `reject` is left out: it is human-only on change sets and not a review verdict on items.
- Call: target starts with `CS-` → `service.reviewChangeset(target, { verdict, comment }, opts)`. Else → `service.addReview(target, { verdict, comment }, opts)`.
- The review is stored with `advisory: true`. An agent `approve` verdict does not change the item status.
- Errors: `PERMISSION_DENIED` (no `review` permission), `SELF_REVIEW_FORBIDDEN` (the agent created the target).

### 4.16 `spec-clarification-ask`

- Title: `Ask clarification`. Description: `Open a question on an item for a human to answer.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "target": { "$ref": "ItemId" },
    "question": { "type": "string", "minLength": 1, "maxLength": 2000 },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "required": ["target", "question"],
  "additionalProperties": false
}
```

- Output: `{ result: clarification, writes, auditRecord }` with `state: "open"`.

### 4.17 `spec-evidence-add`

- Title: `Add evidence`. Description: `Record a code, test, doc or LLM evidence pointer. The excerpt is redacted before it is stored.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "kind": { "type": "string", "enum": ["code", "test", "doc", "llm"] },
    "locator": {
      "type": "object",
      "properties": {
        "path": { "$ref": "RepoPath" },
        "startLine": { "type": "integer", "minimum": 1 },
        "endLine": { "type": "integer", "minimum": 1 },
        "symbol": { "type": "string", "maxLength": 200 },
        "url": { "type": "string", "maxLength": 2000 }
      },
      "additionalProperties": false
    },
    "excerpt": { "type": "string", "maxLength": 500 },
    "attachTo": { "$ref": "ItemId" },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "required": ["kind", "locator"],
  "additionalProperties": false
}
```

- `human-note` is not in the enum, so an agent cannot add it.
- For `code`, `test` and `doc`, the service reads the file, sets `contentHash` and builds the excerpt itself; a passed `excerpt` is ignored. For `llm`, `excerpt` is required (spec 009 contract §8, evidence).
- `attachTo` makes the service append the new EVD ID to that item's `evidence` array in the same write. It fails with `INVALID_TRANSITION` when the item is approved (approved items change only through change sets).
- Output: `{ result: evidence, writes, auditRecord }`.

### 4.18 `spec-review-run`

- Title: `Run spec review`. Description: `Check requirements for ambiguity, gaps, contradictions and duplicates. Records findings.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "paths": { "type": "array", "items": { "$ref": "RepoPath" }, "maxItems": 200 },
    "ids": { "type": "array", "items": { "$ref": "ItemId" }, "maxItems": 1000 },
    "llm": { "type": "boolean" },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "additionalProperties": false
}
```

- Output: `{ result: ReviewRunResult, writes, auditRecord }`. `ReviewRunResult` is in spec 012 data model section 4.

### 4.19 `spec-sync-run`

- Title: `Run sync`. Description: `Compare approved items with the code and record coverage, drift and contradiction findings.`
- Input:

```json
{
  "type": "object",
  "properties": {
    "paths": { "type": "array", "items": { "$ref": "RepoPath" }, "maxItems": 1000 },
    "full": { "type": "boolean" },
    "dryRun": { "type": "boolean" },
    "idempotencyKey": { "type": "string", "pattern": "^[A-Za-z0-9._:-]{1,200}$" }
  },
  "additionalProperties": false
}
```

- Output: `{ result: SyncReport, writes, auditRecord }`. `SyncReport` is in spec 014 data model.

## 5. Example exchange

```text
→ {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"claude-code","version":"2.0.0"}}}
← {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"speccraft","title":"SpecCraft","version":"0.1.0"},"instructions":"…"}}
→ {"jsonrpc":"2.0","method":"notifications/initialized"}
→ {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"spec-requirement-get","arguments":{"id":"REQ-9999"}}}
← {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\"error\":{\"code\":\"NOT_FOUND\",\"details\":{\"id\":\"REQ-9999\"},\"message\":\"Item REQ-9999 not found\"}}"}],"structuredContent":{"error":{"code":"NOT_FOUND","message":"Item REQ-9999 not found","details":{"id":"REQ-9999"}}},"isError":true}}
```
