# Contract: HTTP routes

**Status**: Implemented 2026-12-16. Changes made during implementation are listed in [tasks.md](../tasks.md), "Analysis" and "Status"
**Owner module**: `src/http-routes.js` (table), `src/http-server.js` (server)

## 1. Shared rules

- All bodies are JSON. Replies use `content-type: application/json; charset=utf-8` and `cache-control: no-store`.
- Error body: `{ "error": { "code", "message", "details" } }`. Status comes from `ERROR_CODES[code].httpStatus` (product scope section 6.8).
- Auth and actor (D-21): `Authorization: Bearer <token>` on every route not marked `auth: no`, from loopback too. The token's sha256 must equal a `tokenHash` in `.spec/agents.json`; the matching entry is the actor. Missing or unknown token → 401 `AUTH_REQUIRED`. `X-SpecCraft-Actor` is ignored. Tokens are made by `speccraft token create` (spec 010).
- Mutations: `?dryRun=true` and header `Idempotency-Key: <1-200 chars of [A-Za-z0-9._:-]>`. A bad key → 400 `VALIDATION_FAILED`. Mutation replies are `{ result, writes, auditRecord }`, where `result` is the service method's result object unchanged (009 contract, the `-> result:` line of each method). With `dryRun`, `writes` lists planned writes, `auditRecord` is `null`, and status is 200 even for creates.
- Query values are strings. `limit` and `depth` are parsed with `Number.parseInt`; a non-integer → 400 `VALIDATION_FAILED`.
- Path `:id` values must match the ID pattern for that route (see the "ID" column). A mismatch → 400 `VALIDATION_FAILED`, not 404.
- Every route except `GET /api/health` and static files returns 409 `STORE_NOT_INITIALIZED` when `.spec/project.json` is missing (thrown by the service).
- Common errors on every authenticated route: 400 `VALIDATION_FAILED`, 401 `AUTH_REQUIRED`, 409 `STORE_NOT_INITIALIZED`, 413 `PAYLOAD_TOO_LARGE` (POST/PATCH), 429 `RATE_LIMITED`, 500 `STORE_CORRUPT`, 500 `INTERNAL`. They are not repeated in the tables.

## 2. Route table

### 2.1 System

| Method | Path | Auth | Body / query | Success | Extra errors | Service call |
|---|---|---|---|---|---|---|
| GET | `/api/health` | no | none | 200 `{ status: "ok", version, storeInitialized }` | none | none (reads `package.json` version and checks `.spec/project.json` exists) |
| GET | `/api/whoami` | yes | none | 200 `{ actor: { id, kind } }`, `id` without the kind prefix | none | none (the actor from the token) |
| GET | `/api/project` | yes | none | 200 project summary (as `spec-project-get`) | none | `getProject()` |
| POST | `/api/init` | yes | `{ name? }` | 201 `{ result: { created: true, project }, writes, auditRecord: null }`; 200 with `created: false` and `writes: []` when the store exists | 403 `PERMISSION_DENIED` for an agent token | `init({ name })` |
| GET | `/api/doctor` | yes | none | 200 `{ ok, checks: [{ name, ok, message, details }] }` | none | `doctor()` |
| GET | `/api/audit` | yes | `?since=<sequence>&target=<id>&limit=<1-1000>` | 200 `{ records: [...], verified }`, ascending by `sequence`; `since` is exclusive | none | `readAudit({ since, target, limit })` |
| GET | `/api/providers/health` | yes | none | 200 provider health (unchanged) | 503 `PROVIDER_UNAVAILABLE` | `createProviderRouter(config).health()` (kept from today) |
| POST | `/api/providers/complete` | yes | `{ prompt }` | 200 `{ text, provider }` (unchanged) | 503 `PROVIDER_UNAVAILABLE` | `createProviderRouter(config).complete({ prompt })` (kept from today) |

### 2.2 Items

| Method | Path | ID | Body / query | Success | Extra errors | Service call |
|---|---|---|---|---|---|---|
| GET | `/api/search` | | `?q=&type=&status=&limit=` (q required, limit 1-100, default 20) | 200 `{ results }` (009 contract, `search`) | none | `search({ q, type, status, limit })` |
| GET | `/api/items` | | `?type=&status=&source=&tag=&limit=&cursor=` (limit 1-500, default 100) | 200 `{ items, nextCursor }` | none | `listItems({ type, status, source, tag, limit, cursor })` |
| POST | `/api/items` | | item input (spec 008 data model section 3, without id, version, timestamps) | 201 `{ result: { item }, writes, auditRecord }` | none | `createItem(body, mutation)` |
| GET | `/api/items/:id` | item | none | 200 `{ item }` | 404 `NOT_FOUND` | `getItem(id)` |
| PATCH | `/api/items/:id` | item | `{ patch, expectedVersion, rationale? }` | 200 `{ result: { item }, … }`, or 202 `{ result: { changeset }, … }` when the item is approved | 404 `NOT_FOUND`, 409 `VERSION_CONFLICT`, 409 `INVALID_TRANSITION` | `updateItem(id, patch, { expectedVersion, rationale, ...mutation })` |
| POST | `/api/items/:id/transition` | item | `{ action, rationale?, evidence? }` where action is `propose`, `approve`, `reject`, `deprecate` or `rework` | 200 `{ result: { item }, writes, auditRecord }` | 404, 409 `INVALID_TRANSITION`, 403 `HUMAN_APPROVAL_REQUIRED`, 403 `PERMISSION_DENIED`, 422 `EVIDENCE_REQUIRED`, 422 `RATIONALE_REQUIRED` | `transition(id, { action, rationale, evidence }, mutation)` |
| POST | `/api/items/:id/reviews` | item | `{ verdict, comment }`, verdict `approve`, `request-changes` or `comment` (009 contract, `addReview`); comment 1-2000 characters | 201 `{ result: { item, review }, writes, auditRecord }` | 404, 403 `PERMISSION_DENIED`, 403 `SELF_REVIEW_FORBIDDEN` | `addReview(id, { verdict, comment }, mutation)` |

### 2.3 Links and analysis

| Method | Path | ID | Body / query | Success | Extra errors | Service call |
|---|---|---|---|---|---|---|
| GET | `/api/links` | | `?from=&to=&type=` | 200 `{ links }` | none | `listLinks({ from, to, type })` |
| POST | `/api/links` | | `{ from, to, type, evidence?, rationale?, confidence? }` | 201 `{ result: { link }, … }` | 404 (endpoint item missing), 400 rule `unique` | `createLink(body, mutation)` |
| DELETE | `/api/links/:id` | `LINK-` | none | 200 `{ result: { link }, … }` with the removed link; the link file is deleted (009 contract, `removeLink`) | 404, 403 `PERMISSION_DENIED` | `removeLink(id, mutation)` |
| GET | `/api/trace/:id` | item | `?depth=1-8` (default 3) | 200 trace result (spec 016 data model, "Trace result") | 404 | `trace(id, { depth })` |
| GET | `/api/impact/:id` | item | none | 200 impact report (spec 016 data model, "Impact report") | 404 | `impact({ id })` |
| POST | `/api/impact` | | `{ paths: string[] }` (1-200) | 200 impact report (spec 016 data model, "Impact report") | 400 `PATH_OUTSIDE_ROOT` | `impact({ paths })` |
| POST | `/api/context` | | `{ target, task?, budget? }` | 200 manifest (spec 015) | 404, 422 `BUDGET_TOO_SMALL` | `buildContext({ target, task, budget })` |

`POST /api/impact` and `POST /api/context` are reads. They are POST because the input can be long. They take no `dryRun` and no `Idempotency-Key`.

### 2.4 Review, findings and code

| Method | Path | ID | Body / query | Success | Extra errors | Service call |
|---|---|---|---|---|---|---|
| POST | `/api/review` | | `{ paths?, ids?, llm? }` | 200 `{ result: ReviewRunResult, writes, auditRecord }` | 400 `PATH_OUTSIDE_ROOT`, 503 `PROVIDER_UNAVAILABLE` (only with `llm: true`) | `reviewSpec({ paths, ids, llm }, mutation)` |
| GET | `/api/findings` | | `?state=open\|resolved\|all&severity=&category=&target=&limit=&cursor=` | 200 `{ findings, counts, nextCursor }` | 400 `VALIDATION_FAILED` (bad filter value) | `listFindings({ state, severity, category, target, limit, cursor })` |
| POST | `/api/findings/:id/resolve` | `FIND-` | `{ resolution, rationale }`, resolution `fixed`, `accepted-risk` or `false-positive` | 200 `{ result: { item: finding }, writes, auditRecord }` | 404, 409 `INVALID_TRANSITION` (already resolved), 422 `RATIONALE_REQUIRED`, 403 `HUMAN_APPROVAL_REQUIRED` (accepted-risk or false-positive by an agent) | `resolveFinding(id, { resolution, rationale }, mutation)` |
| POST | `/api/reverse` | | `{ paths?, kinds? }`, `kinds` any of `route`, `function`, `test`, `guard` | 200 `{ result: ReverseResult, writes, auditRecord }`; each of `result.candidates` carries `rejectedBefore` | 400 `PATH_OUTSIDE_ROOT`, `VALIDATION_FAILED` | `reverse({ paths, kinds }, mutation)` |
| POST | `/api/sync` | | `{ paths?, full? }` | 200 `{ result: SyncReport, writes, auditRecord }` | 400 `PATH_OUTSIDE_ROOT` | `sync({ paths, full }, mutation)` |
| POST | `/api/verify` | | `{ failOn? }`, `low\|medium\|high\|critical\|none`, default `high` | 200 `{ report, failOn, failed, worst }` | none | `verify({ failOn })` |

`POST /api/verify` returns 200 even when `failed` is true. The CLI maps `failed` to exit 10; HTTP callers read the field.

### 2.5 Change sets, clarifications, evidence

| Method | Path | ID | Body / query | Success | Extra errors | Service call |
|---|---|---|---|---|---|---|
| GET | `/api/changesets` | | `?status=open\|applied\|rejected\|all` (default open) | 200 `{ changesets }` | none | `listChangesets({ status })` |
| POST | `/api/changesets` | | `{ title, rationale, operations }` | 201 `{ result: { changeset }, … }` | none | `createChangeset(body, mutation)` |
| GET | `/api/changesets/:id` | `CS-` | none | 200 `{ changeset }` | 404 | `getChangeset(id)` |
| POST | `/api/changesets/:id/reviews` | `CS-` | `{ verdict, comment? }`, verdict `approve`, `request-changes`, `reject` or `comment`; `reject` needs a comment | 201 `{ result: { changeset, review }, … }` | 404, 403 `PERMISSION_DENIED`, 403 `SELF_REVIEW_FORBIDDEN`, 403 `HUMAN_APPROVAL_REQUIRED` (agent `reject`), 409 `INVALID_TRANSITION`, 422 `RATIONALE_REQUIRED` | `reviewChangeset(id, { verdict, comment }, mutation)` |
| POST | `/api/changesets/:id/apply` | `CS-` | none (the change set already holds its rationale) | 200 `{ result: { changeset, created, updated, removed }, writes, auditRecord }` | 404, 403 `HUMAN_APPROVAL_REQUIRED`, 409 `VERSION_CONFLICT` with `details.conflicts`, 409 `INVALID_TRANSITION`, 422 `EVIDENCE_REQUIRED` | `applyChangeset(id, mutation)` |
| POST | `/api/clarifications` | | `{ target, question }` | 201 `{ result: clarification, … }` | 404 | `createClarification({ target, question }, mutation)` |
| POST | `/api/clarifications/:id/answer` | `CLAR-` | `{ answer }` | 200 `{ result: clarification, … }` | 404, 409 `INVALID_TRANSITION`, 403 `HUMAN_APPROVAL_REQUIRED` | `answerClarification(id, { answer }, mutation)` |
| POST | `/api/evidence` | | `{ kind, locator, excerpt?, attachTo? }` | 201 `{ result: evidence, … }` | 400 `PATH_OUTSIDE_ROOT`, 404 | `addEvidence(body, mutation)` |

### 2.6 Spec Kit and agent files (owned by spec 017)

| Method | Path | Body | Success | Service call |
|---|---|---|---|---|
| POST | `/api/export/speckit` | `{ out?, ids?, force? }` | 200 `{ result, writes, auditRecord }` | `exportSpeckit({ ...body, ...mutation })` |
| POST | `/api/import/speckit` | `{ from? }` | 200 `{ result, writes, auditRecord }` | `importSpeckit({ ...body, ...mutation })` |
| POST | `/api/agents/generate` | `{ targets? }` | 200 `{ result, writes, auditRecord }` | `generateAgentFiles({ ...body, ...mutation })` |

Spec 017 defines bodies, errors and results. This spec only registers the routes.

### 2.7 Static UI

| Method | Path | Auth | Result |
|---|---|---|---|
| GET | `/` | no | 302 `Location: /ui/` |
| GET | `/ui/` | no | `web/review/index.html` |
| GET | `/ui/<file>` | no | file under `web/review/`, or 404 |

### 2.8 Removed (decision D-15)

`GET|POST /api/scan`, `/api/reconstruct`, `/api/drift`, `/api/proposals`, `/api/proposals/:id`. All return 404 `NOT_FOUND` with `details.path`. No alias and no redirect.

## 3. Route definition shape

```js
{ method: "POST", pattern: "/api/items/:id/transition", idPattern: ITEM_ID, auth: true, mutation: true,
  handler: async ({ service, params, body, mutation }) => ({ status: 200, body: await service.transition(params.id, body, mutation) }) }
```

`matchRoute(method, pathname)` returns `{ route, params }`, `{ allowed: ["GET", "POST"] }` for a known path with the wrong method, or `null`. Patterns are split on `/`; `:name` segments match one non-empty segment and are `decodeURIComponent`-ed. Routes are matched in table order. `/api/impact/:id` is listed after `POST /api/impact`.

## 4. CLI, MCP, HTTP mapping {#cli-mcp-http-mapping}

| Service method | CLI (spec 010) | MCP tool | HTTP |
|---|---|---|---|
| `init` | `speccraft init` | none | `POST /api/init` |
| `getProject` | `speccraft status` | `spec-project-get` | `GET /api/project` |
| `search` | `speccraft search <q>` | `spec-search` | `GET /api/search` |
| `listItems` | `speccraft list` | `spec-item-list` | `GET /api/items` |
| `getItem` | `speccraft show <id>` | `spec-item-get`, `spec-requirement-get` | `GET /api/items/:id` |
| `createItem` | `speccraft add <type>` | `spec-item-propose` (source inferred) | `POST /api/items` |
| `updateItem` | `speccraft edit <id>` | `spec-item-update` | `PATCH /api/items/:id` |
| `transition` | `speccraft propose\|approve\|reject\|deprecate\|rework <id>` | none | `POST /api/items/:id/transition` |
| `addReview` | `speccraft review add <id>` | `spec-review-add` | `POST /api/items/:id/reviews` |
| `createLink` | `speccraft link <from> <to> --type` | `spec-link-propose` | `POST /api/links` |
| `listLinks` | `speccraft links` | none (`spec-trace` covers reads) | `GET /api/links` |
| `removeLink` | `speccraft unlink <LINK-id>` | none | `DELETE /api/links/:id` |
| `trace` | `speccraft trace <id>` | `spec-trace` | `GET /api/trace/:id` |
| `impact` | `speccraft impact <id\|paths…>` | `spec-impact` | `GET /api/impact/:id`, `POST /api/impact` |
| `buildContext` | `speccraft context <target>` | `spec-context-build` | `POST /api/context` |
| `reviewSpec` | `speccraft review [paths…]` | `spec-review-run` | `POST /api/review` |
| `listFindings` | `speccraft findings` | `spec-findings-list` | `GET /api/findings` |
| `resolveFinding` | `speccraft findings resolve <id>` | none | `POST /api/findings/:id/resolve` |
| `reverse` | `speccraft reverse [paths…]` | none | `POST /api/reverse` |
| `sync` | `speccraft sync` | `spec-sync-run` | `POST /api/sync` |
| `verify` | `speccraft verify --fail-on` | none | `POST /api/verify` |
| `createChangeset` | `speccraft changeset create` | `spec-changeset-create` | `POST /api/changesets` |
| `listChangesets` | `speccraft changeset list` | none | `GET /api/changesets` |
| `getChangeset` | `speccraft changeset show <id>` | `spec-changeset-get` | `GET /api/changesets/:id` |
| `reviewChangeset` | `speccraft changeset review <id>` | `spec-review-add` (CS- target) | `POST /api/changesets/:id/reviews` |
| `applyChangeset` | `speccraft changeset apply <id>` | none | `POST /api/changesets/:id/apply` |
| `createClarification` | `speccraft clarify <id> <question>` | `spec-clarification-ask` | `POST /api/clarifications` |
| `answerClarification` | `speccraft clarify answer <CLAR-id>` | none | `POST /api/clarifications/:id/answer` |
| `addEvidence` | `speccraft evidence add` | `spec-evidence-add` | `POST /api/evidence` |
| `readAudit` | `speccraft audit` | none | `GET /api/audit` |
| `doctor` | `speccraft doctor` | none | `GET /api/doctor` |
| `exportSpeckit` | `speccraft export --target speckit` | none | `POST /api/export/speckit` |
| `importSpeckit` | `speccraft import --source speckit` | none | `POST /api/import/speckit` |
| `generateAgentFiles` | `speccraft agents generate` | none | `POST /api/agents/generate` |
| (none) | `speccraft serve` | none | starts this server |
| (none) | `speccraft mcp` | starts the MCP server | none |

CLI command names follow spec 010. If spec 010 names a command differently, spec 010 wins and this column is updated.
