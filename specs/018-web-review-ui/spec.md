# Feature Specification: Web review UI

**Feature Branch**: `018-web-review-ui`
**Created**: 2026-11-27
**Status**: Draft, 2026-11-27
**Scope**: [product scope](../../docs/product-scope.md), criteria AC-12, AC-15 and FR-020

## User Scenarios & Testing

### User Story 1 - Review proposed items (Priority: P1)

A reviewer runs `speccraft serve` and opens `http://127.0.0.1:8787/ui/`. The review queue lists proposed items and open change sets. The reviewer opens one, reads its evidence, and approves or rejects it with a rationale. The item's status changes in `.spec/` and an audit record is written.

**Why this priority**: Human approval is the core trust rule of SpecCraft. Reviewing many candidates in a terminal is slow; a page is faster and less error-prone.

**Independent Test**: Start the server on a temp copy of the membership fixture. Approve one proposed item through the UI. Check the item file and the audit log.

**Acceptance Scenarios**:

1. **Given** three proposed items, **When** the reviewer opens `#/review`, **Then** all three are listed with type, title, source, confidence and evidence count.
2. **Given** a proposed item with evidence, **When** the reviewer clicks Approve, enters a rationale and confirms, **Then** the item shows status `approved` and the queue no longer lists it.
3. **Given** a proposed item with no evidence, **When** the reviewer views it, **Then** the Approve button is disabled and the text "Add evidence before approving" is linked to it with `aria-describedby`.
4. **Given** another user changed the item since it loaded, **When** the reviewer approves, **Then** the error box shows `VERSION_CONFLICT` with the hint "Reload to see the latest version" and nothing is changed.
5. **Given** an open change set, **When** the reviewer opens it, **Then** each operation shows the current value (fetched with `getItem` for its target) and the proposed value side by side, and Apply is enabled only after an approving review.

### User Story 2 - Browse and trace knowledge (Priority: P1)

A developer opens `#/items`, filters by type and status, opens a requirement, and sees its links to rules, code, tests and decisions grouped by relationship.

**Why this priority**: Reviewers need context before they approve. Developers need to see what a requirement touches.

**Independent Test**: On the fixture, open REQ-0001 and check that its trace lists the linked rule, code symbol and test.

**Acceptance Scenarios**:

1. **Given** the fixture, **When** the user selects type `requirement` and status `approved`, **Then** only approved requirements are listed and the URL hash holds the filter (`#/items?type=requirement&status=approved`).
2. **Given** more than 50 matches, **When** the list loads, **Then** 50 are shown with a "Load more" button that fetches the next page with the returned cursor.
3. **Given** REQ-0001, **When** the user opens it, **Then** the page shows its fields, evidence with path and line range, and a trace grouped by relationship type.

### User Story 3 - Findings, impact and context (Priority: P2)

A user opens `#/findings` to see open quality findings, resolves one with a reason, opens `#/impact/REQ-0001` to see what a change would touch, and opens `#/context/REQ-0001` to preview the context pack an agent would get.

**Why this priority**: These views use the same API as the CLI. They make results easier to read but are not needed to approve knowledge.

**Independent Test**: On the fixture, resolve one finding, open the impact view and context view for REQ-0001, and check the shown numbers match the API response.

**Acceptance Scenarios**:

1. **Given** open findings, **When** the user filters by severity `high`, **Then** only high findings are listed, each with its category, target and message.
2. **Given** a finding, **When** the user resolves it as `accepted-risk` with a rationale, **Then** it leaves the open list.
3. **Given** REQ-0001, **When** the user opens its impact view, **Then** affected items are grouped by type with their path from REQ-0001.
4. **Given** REQ-0001 and budget 4000, **When** the user opens its context view, **Then** it shows estimated tokens, budget, included items, dropped items with reasons, and the context text in a `<pre>` block.

### Edge Cases

- Store not initialized: every view shows the error box with `STORE_NOT_INITIALIZED` and the hint "Run `speccraft init` in the repository".
- Server stopped while the page is open: the error box shows "Cannot reach SpecCraft at <origin>. Is `speccraft serve` running?"
- No token set: the UI shows only the token form and makes no API call except `GET /api/health`. A 401 `AUTH_REQUIRED` clears the stored token and shows the form again.
- Token belongs to an agent actor: approve and reject buttons are hidden; the server would refuse them anyway.
- The server reads `.spec/agents.json` on every request, so a revoked token gets 401 `AUTH_REQUIRED` on the next call: the stored token is cleared and the token form appears. The token is kept in `sessionStorage` only.
- Item text contains HTML or script: it is shown as text. The UI never uses `innerHTML` for data.
- Very long statement or excerpt: text wraps; `<pre>` blocks scroll inside their box, not the page.
- Unknown hash route: shows "Page not found" with a link to `#/items`.
- Request to `/ui/../package.json` or `/ui/%2e%2e/package.json`: 404.
- Browser without JavaScript: `index.html` shows "SpecCraft review needs JavaScript."

## Requirements

### Functional Requirements

- **FR-001**: The HTTP server MUST serve files under `web/review/` at `/ui/`, and the repository-root `styles.css` at `/ui/styles.css`. `GET /` and `GET /ui` MUST redirect 302 to `/ui/`.
- **FR-002**: Static serving MUST reject any path that resolves outside `web/review/` with 404, including encoded `..` and backslashes, and MUST only serve the extensions in [contracts/static-serving.md](contracts/static-serving.md).
- **FR-003**: Static responses MUST send `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **FR-004**: The UI MUST use only the HTTP API in [contracts/ui-api-usage.md](contracts/ui-api-usage.md). It MUST NOT read `.spec/` files directly.
- **FR-005**: The UI MUST send `Authorization: Bearer <token>` on every request except `GET /api/health`. The person pastes the token once (from `speccraft token create`); it is kept in `sessionStorage` key `speccraft.token` and never in `localStorage`. The UI shows the actor returned by `GET /api/whoami` and MUST NOT send `X-SpecCraft-Actor`.
- **FR-006**: The UI MUST show `VERSION_CONFLICT` (from an item edit or a change set apply) with a reload button and MUST NOT retry it. Transitions carry no version; the service checks the state machine (009 contract, `transition`).
- **FR-007**: Approve and reject MUST require a non-empty rationale, entered in a native `<dialog>`.
- **FR-008**: The UI MUST render all data with `textContent`, `setAttribute` or `createElement`. `innerHTML`, `outerHTML`, `insertAdjacentHTML` and `document.write` MUST NOT appear in `web/review/`.
- **FR-009**: The UI MUST meet WCAG 2.2 AA: landmarks, a skip link, one `h1` per view with focus moved to it on route change, visible focus, labels on every input, colour contrast ≥ 4.5:1 for text, no keyboard trap, no single-key shortcuts, and target size ≥ 24×24 CSS px.
- **FR-010**: The UI MUST use the theme tokens from `styles.css` (`--bg`, `--panel`, `--line`, `--text`, `--muted`, `--accent`, `--accent-2`, `--accent-3`). `review.css` MUST NOT contain hex, `rgb(` or `hsl(` colour literals.
- **FR-011**: `--accent` (`#c74d32`) is about 4.05:1 on `--bg`. It MUST only be used for borders, icons and large text (≥ 24px, or ≥ 18.66px bold). Normal-size text uses `--text`, `--muted` or `--accent-2`.
- **FR-012**: The UI MUST load no third-party resources. Fonts fall back to the system stack when IBM Plex Sans is not installed.
- **FR-013**: The UI MUST need no build step and no new npm dependency.

### Key Entities

- **View**: a module in `web/review/views/` that exports `render(container, params, api)` and returns a `Promise<void>`.
- **Route**: a hash pattern mapped to a view; see [data-model.md](data-model.md).
- **UI state**: token (`sessionStorage`), actor from `GET /api/whoami` (memory only), current route and filters (URL hash).

## Success Criteria

### Measurable Outcomes

- **SC-001**: `test/web-ui.test.js` passes on Windows, macOS and Linux.
- **SC-002**: The axe check in [quickstart.md](quickstart.md) reports zero violations at WCAG 2.2 A and AA on each of the six routes (AC-15).
- **SC-003**: A reviewer can approve one proposed item from the queue in at most 4 actions: open item, Approve, type rationale, Confirm.
- **SC-004**: Every view renders its first content within 1 s on the 1k-file benchmark fixture from spec 019, measured with the browser Performance panel.

## Assumptions

- Spec 011 provides the HTTP routes and the response shapes in [contracts/ui-api-usage.md](contracts/ui-api-usage.md), including the `{ result, writes, auditRecord }` envelope on mutations and the `{ error: { code, message, details } }` body on failures. If 011 differs, only `web/review/api.js` changes.
- The server binds to 127.0.0.1 only (product scope §9). Token auth is optional and owned by spec 011.
- The marketing page `index.html`, `script.js` and the demo `src/app.js` stay as they are. They are not served by `speccraft serve` and not shipped in the npm package.
- Supported browsers: current Chrome, Edge, Firefox and Safari. `<dialog>` and ES modules are required.
