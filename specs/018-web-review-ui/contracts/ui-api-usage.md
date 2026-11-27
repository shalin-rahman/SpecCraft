# HTTP calls used by the review UI

Spec 011 owns these routes ([011 HTTP routes contract](../../011-mcp-http-adapters/contracts/http-routes.md)). This list is what the UI depends on. If the two disagree, 011 wins and this file is fixed. All responses are JSON. Errors are `{ "error": { "code", "message", "details" } }` with the HTTP status from product scope §6.8, the shared error table.

Headers on every request: `Accept: application/json` and, on every route except `GET /api/health`, `Authorization: Bearer <token>`. On mutations also `Content-Type: application/json`. The UI never sends `X-SpecCraft-Actor`; the server takes the actor from the token (product scope §6.5, actors and permissions).

Mutation replies are `{ result, writes, auditRecord }`. `result` is the service result from the 009 service contract.

| UI function | Method and path | Request | Response used |
| --- | --- | --- | --- |
| `health` | `GET /api/health` | | `{ status: "ok", version }` |
| `whoami` | `GET /api/whoami` | | `{ actor: { id, kind } }` |
| `project` | `GET /api/project` | | `{ name, schemaVersion, counts: { [type]: { [status]: n } } }` |
| `listItems` | `GET /api/items?type&status&source&limit=50&cursor` | | `{ items: [Item], nextCursor: string \| null }` |
| `search` | `GET /api/search?q&type&status&limit=50` | | `{ results: [{ id, type, status, title, score, snippet }] }` |
| `getItem` | `GET /api/items/:id` | | `{ item }`, the full item from the spec 008 data model |
| `trace` | `GET /api/trace/:id?depth=2` | | spec 016 "Trace result": `{ id, depth, truncatedDepth, nodes: [{ id, type, status, distance, path }] }` |
| `links` | `GET /api/links?from=:id` and `GET /api/links?to=:id`, merged by link ID | | `{ links: [Link] }` each |
| `transition` | `POST /api/items/:id/transition` | `{ action, rationale }` | `result.item` |
| `addReview` | `POST /api/items/:id/reviews` | `{ verdict: "approve" \| "request-changes" \| "comment", comment }` | `result.item`, `result.review` |
| `listChangesets` | `GET /api/changesets?status=open` | | `{ changesets: [ChangeSet] }` |
| `getChangeset` | `GET /api/changesets/:id` | | `{ changeset }` |
| `reviewChangeset` | `POST /api/changesets/:id/reviews` | `{ verdict: "approve" \| "request-changes" \| "reject" \| "comment", comment }` | `result.changeset`, `result.review` |
| `applyChangeset` | `POST /api/changesets/:id/apply` | `{}` | `result.changeset`, `result.created`, `result.updated`, `result.removed` |
| `listFindings` | `GET /api/findings?state&severity` | | `{ findings: [Finding], counts, nextCursor }` |
| `resolveFinding` | `POST /api/findings/:id/resolve` | `{ resolution, rationale }` | `result.item` (the finding) |
| `impact` | `GET /api/impact/:id` | | spec 016 "Impact report": `affected[{ id, kind, type, status, distance, severity, path, reason }]`, `summary`, `truncatedDepth`, `message` |
| `context` | `POST /api/context` | `{ target, budget }` | spec 015 manifest: `estimatedTokens`, `budget`, `usableBudget`, `included[{ id, kind, section, tokens, reason }]`, `dropped[{ id, tokens, reason }]`, `rendered` |

The list page shows from each `Item`: `id`, `type`, `title`, `status`, `source`, `confidence`, `evidence.length`, `updatedAt`. When the search box has text, the page calls `search` instead of `listItems` and hides "Load more" (search has no cursor).

Transition `action` values the UI sends: `approve` and `reject` from `proposed`; `deprecate` from `approved`. Rationale is required for all three (422 `RATIONALE_REQUIRED` when empty). Transitions carry no `expectedVersion`; the service checks the state machine (009 contract, `transition`).

`resolution` values are fixed by spec 012 (data model §6, where `resolveFinding` is defined): `fixed`, `accepted-risk`, `false-positive`. The UI offers all three to a human; the server rejects `accepted-risk` and `false-positive` from an agent with 403 `HUMAN_APPROVAL_REQUIRED`.

Change set operations do not carry the target's current value. For each `update`, `deprecate` and `unlink` operation, the change set page calls `getItem(target)` (or reads the link from `links`) and shows the current value next to the `patch`. A 404 shows "Target no longer exists".

Trace and impact paths: `path` is a list of steps `{ from, type, to, link?, status? }` (spec 016 data model, "Impact report" and "Trace result"). The UI renders it as `from` then each step's ` —type→ to`, for example `REQ-0001 —governed-by→ RULE-0002 —implemented-in→ code:src/a.js#close`. A step with `status: "proposed"` is shown with a "proposed" badge. The item page groups trace nodes by relationship: the `type` of the last step in each node's `path`.

## What the UI does with each status

| HTTP | UI action |
| --- | --- |
| 2xx | render `body.result` for mutations, `body` for reads |
| 401 `AUTH_REQUIRED` | show token form, retry once after the user submits |
| 409 `VERSION_CONFLICT` | show error box with reload button; never auto-retry. On apply, list `details.conflicts` (`target`, `baseVersion`, `currentVersion`) |
| other 4xx/5xx | show error box |
| fetch throws | show `NETWORK` error box |
