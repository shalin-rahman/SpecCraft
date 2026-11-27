# Tasks: Web review UI

**Input**: [spec.md](spec.md), [plan.md](plan.md), [data-model.md](data-model.md), [contracts/](contracts/)
**Format**: `[ID] [P?] [Story] Description`.
**Prerequisite**: spec 011 HTTP routes in [contracts/ui-api-usage.md](contracts/ui-api-usage.md).

## Phase 1: Serving

- [ ] T001 Create `src/static-ui.js` per [contracts/static-serving.md](contracts/static-serving.md) and call it from `src/http-server.js`. Tests in `test/web-ui.test.js` (start the server on port 0):
  - `GET / redirects to /ui/`
  - `GET /ui/ returns index.html as text/html`
  - `GET /ui/app.js returns text/javascript`
  - `GET /ui/styles.css returns the repository styles.css`
  - `static responses carry CSP nosniff and no-referrer headers`
  - `GET /ui/../package.json returns 404`
  - `GET /ui/%2e%2e/package.json returns 404`
  - `GET /ui/..%5cpackage.json returns 404`
  - `GET /ui/.hidden returns 404`
  - `GET /ui/readme.txt returns 404 for an extension not on the list`
  - `POST /ui/ returns 404 with details.allowed`
  - `404 body does not echo the request path`

## Phase 2: Shell and helpers

- [ ] T002 [P] Create `web/review/format.js` per [data-model.md](data-model.md). Tests in `test/web-format.test.js`:
  - `formatConfidence shows a percent and n/a for null`
  - `formatLocator with and without lines`
  - `errorHint returns the hint for each known code and a default for unknown`
  - `buildQuery drops empty values and sorts keys`
  - `groupBy keeps first-seen order`
  - `canApprove is false without evidence and false when not proposed`
- [ ] T003 [P] Create `web/review/dom.js` with `h()`. Test `h rejects on* attributes` and `h turns strings into text nodes` using a minimal fake `document` object in the test.
- [ ] T004 Create `web/review/index.html`: `<html lang="en">`, skip link to `#view`, `<header>` with site name and `<nav>` (Items, Review, Findings), `<main id="view" tabindex="-1">`, `<noscript>`, `<link rel="stylesheet" href="review.css">`, `<script type="module" src="app.js">`. Tests:
  - `index.html has lang, one main, one nav and a skip link as first focusable element`
  - `index.html loads no third-party URL`
- [ ] T005 Create `web/review/api.js` per [contracts/ui-api-usage.md](contracts/ui-api-usage.md). Tests with an injected fake `fetch`:
  - `api sends Authorization on every call except health`
  - `api never sends X-SpecCraft-Actor`
  - `api throws ApiError with code and status from the error body`
  - `api turns a fetch rejection into ApiError NETWORK`
  - `api returns body.result for mutations`
  - `links merges from and to results by link id`
  - `transition sends action and rationale only`
- [ ] T006 Create `web/review/app.js`: `parseRoute`, router, token form, actor shown from `whoami`, focus on `h1` after render. Tests:
  - `parseRoute maps each route in the data model`
  - `parseRoute returns notFound for an id that does not match the pattern`
  - `parseRoute reads query params from the hash`
- [ ] T007 Create `web/review/review.css`: `@import url("styles.css")`, layout under `.review-app`, focus ring `outline: 3px solid var(--accent-2)`, buttons min 24×24 px. Test `review.css has no colour literals` (regex `#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(`).

## Phase 3: Views

- [ ] T008 [US2] `views/browse.js`: filter form (type, status, source selects; search input with label), list as a table with caption, "Load more" with cursor.
- [ ] T009 [US2] `views/item.js`: fields as a `<dl>`, evidence list with `formatLocator`, trace grouped by the `type` of each node's last path step (contracts/ui-api-usage.md, "Trace and impact paths"), actions (Approve, Reject, Deprecate) shown per status. Approve and Reject open a `<dialog>` with a required rationale `<textarea>`. Approve disabled per `canApprove` with `aria-describedby`.
- [ ] T010 [US1] `views/review-queue.js`: two tabs (`items`, `changesets`) as links that change the hash; change set detail calls `getItem` for each `update`, `deprecate` and `unlink` target and shows current and proposed values in a two-column table ("Target no longer exists" on 404); a 409 `VERSION_CONFLICT` on apply lists `details.conflicts`; Apply enabled only when the change set has an approving review.
- [ ] T011 [P] [US3] `views/findings.js`: state and severity filters, resolve dialog with a resolution select (`fixed`, `accepted-risk`, `false-positive`) and a required rationale.
- [ ] T012 [P] [US3] `views/impact.js` and `views/context.js`: impact lists `affected` grouped by `severity`, with each path shown as `REQ-0001 —governed-by→ RULE-0002 —implemented-in→ code:src/a.js#close` and `summary` above the list; context shows `estimatedTokens` of `usableBudget`, the `included` and `dropped` tables, and `rendered` in `<pre>`.
- [ ] T013 Test across all views: `no file in web/review uses innerHTML outerHTML insertAdjacentHTML or document.write` (read every `.js` file and assert no match).

## Phase 4: Verify and docs

- [ ] T014 Add `specs/018-web-review-ui/axe-check.mjs` as described in [quickstart.md](quickstart.md). Run it and fix every violation.
- [ ] T015 Walk through [quickstart.md](quickstart.md) on Windows and one other OS. Record the result in the release checklist.
- [ ] T016 Update `docs/user-guide.md` with "Review in the browser".
- [ ] T017 Run `npm test`. Tick the checklist and update the Status line.
