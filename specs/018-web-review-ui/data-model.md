# Data model: web review UI

## Files

```text
web/review/
  index.html        shell: landmarks, skip link, <main id="view">, <noscript>, token form
  app.js            boot, hash router, token handling and `whoami`, focus on route change
  api.js            fetch client; one function per API call; throws ApiError
  format.js         pure helpers, no DOM; importable from Node tests
  dom.js            h(tag, attrs, ...children) builder using createElement and textContent
  review.css        @import url("styles.css"); layout and components using var() tokens
  views/
    browse.js       #/items
    item.js         #/items/:id
    review-queue.js #/review
    findings.js     #/findings
    impact.js       #/impact/:id
    context.js      #/context/:id
```

## Routes

| Hash | View | Params | `h1` text |
| --- | --- | --- | --- |
| `#/` or empty | redirect to `#/items` | | |
| `#/items` | browse | `type`, `status`, `source`, `q` from query | "Knowledge items" |
| `#/items/:id` | item | `id` | `<id>: <title>` |
| `#/review` | review-queue | `tab` = `items` (default) or `changesets` | "Review queue" |
| `#/findings` | findings | `state` (default `open`), `severity` | "Findings" |
| `#/impact/:id` | impact | `id` | "Impact of <id>" |
| `#/context/:id` | context | `id`, `budget` (default 4000) | "Context for <id>" |
| anything else | not found | | "Page not found" |

`:id` must match `^[A-Z]+-\d{4,}$`. Otherwise the not-found view is shown and no request is sent.

## Module interfaces

```js
// app.js
export function parseRoute(hash)            // → { view: "item", params: { id: "REQ-0001" } }
export function start(window)               // wires hashchange, renders first route

// api.js
export class ApiError extends Error { code; status; details; }
export function createApi({ fetch, origin, getToken })
// returns { health, whoami, project, listItems, search, getItem, trace, links, transition, addReview,
//           listChangesets, getChangeset, reviewChangeset, applyChangeset,
//           listFindings, resolveFinding, impact, context }

// format.js (pure)
export function formatConfidence(n)        // 0.6 → "60%"; null → "n/a"
export function formatDate(iso)             // "2026-11-27T10:00:00Z" → "2026-11-27 10:00 UTC"
export function formatLocator(loc)          // { path, startLine, endLine } → "src/a.js:10-14"; no lines → "src/a.js"
export function statusLabel(status)         // "proposed" → "Proposed"
export function errorHint(code)             // see table below; unknown → "See the server log for details."
export function groupBy(list, key)          // → Map in first-seen order
export function buildQuery(params)          // drops empty values, sorts keys → "?status=open&type=requirement"
export function canApprove(item)            // status === "proposed" && evidence.length > 0

// dom.js
export function h(tag, attrs, ...children)  // strings become text nodes; attrs set with setAttribute; on* attrs rejected
```

## Error hints (`errorHint`)

| Code | Hint |
| --- | --- |
| `STORE_NOT_INITIALIZED` | Run `speccraft init` in the repository. |
| `NOT_FOUND` | This item does not exist. It may have been removed. |
| `VERSION_CONFLICT` | Someone changed this since you loaded it. Reload to see the latest version. |
| `INVALID_TRANSITION` | This status change is not allowed from the current status. |
| `VALIDATION_FAILED` | Check the highlighted fields. |
| `PERMISSION_DENIED` | Your actor is not allowed to do this. |
| `AUTH_REQUIRED` | Enter the server token. |
| `NETWORK` (client-side) | Cannot reach SpecCraft at `<origin>`. Is `speccraft serve` running? |

## Client state

| Key | Storage | Value |
| --- | --- | --- |
| `speccraft.token` | `sessionStorage` | bearer token from `speccraft token create`; cleared on 401; never logged or shown after entry |

Both reads and writes are wrapped in `try/catch`; if storage is blocked, the values live in memory for the tab.

## View states

Each view sets `aria-busy="true"` on `#view` while loading. If loading takes over 300 ms, it shows "Loading…" in a `role="status"` element. Empty results show a view-specific line:

| View | Empty text |
| --- | --- |
| browse | No items match these filters. |
| review-queue (items) | Nothing to review. |
| review-queue (changesets) | No open change sets. |
| findings | No open findings. |
| impact | Nothing else depends on this item. |
| item trace | No links yet. |

Errors replace the view content with `<div role="alert">` holding the code, the server message and the hint.
