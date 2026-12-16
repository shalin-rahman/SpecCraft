# Feature Specification: MCP and HTTP adapters

**Feature Branch**: `011-mcp-http-adapters`
**Created**: 2026-11-27
**Status**: Implemented 2026-12-16; see tasks.md
**Scope**: [product scope](../../docs/product-scope.md), section 4 (capabilities: FR-017, FR-019, FR-024 single team) and section 6 (shared contracts)
**Depends on**: 008 (store), 009 (service layer, lifecycle, permissions), 012, 013, 014, 015, 016 (service methods the adapters expose)

## Summary

Agents reach SpecCraft through an MCP server on stdio. People, the web review UI and scripts reach it through the HTTP API. Both adapters call only the service from `src/spec-service.js`. Neither adapter holds business rules. They parse input, pick the actor, call one service method, and map the result or the `SpecError` to the wire format.

The HTTP routes are replaced in place (decision D-15 in the product scope). The old scan routes are removed: `/api/scan`, `/api/reconstruct`, `/api/drift`, `/api/proposals`. There is no `/api/v1` prefix and there are no aliases. `/api/providers/health` and `/api/providers/complete` stay.

## User Scenarios & Testing

### User Story 1 - An agent reads approved requirements over MCP (Priority: P1)

A developer adds `npx speccraft mcp` to their agent's MCP config. The agent lists the tools and calls `spec-requirement-get` and `spec-search`.

**Why this priority**: Product scope AC-03 and AC-04. This is the main reason the product exists.

**Independent Test**: Spawn `node bin/speccraft.js mcp` with `cwd` set to a copy of the fixture. Send `initialize`, `notifications/initialized`, `tools/list` and `tools/call`. Check the replies.

**Acceptance Scenarios**:

1. **Given** the fixture store, **When** the client calls `spec-requirement-get` with `{ "id": "REQ-0001" }`, **Then** the result has `isError: false` and `structuredContent.item.status` is `approved`.
2. **Given** two separate server processes with client names `agent-a` and `agent-b`, **When** each calls `spec-requirement-get REQ-0001`, **Then** the `content[0].text` strings are byte-identical.
3. **Given** a client that has not sent `initialize`, **When** it calls `tools/list`, **Then** it gets JSON-RPC error `-32002` and no tool runs.

### User Story 2 - An agent proposes changes but cannot approve them (Priority: P1)

An agent proposes a requirement, a link and a change set, adds evidence and asks a clarification. A human approves later in the CLI or UI.

**Why this priority**: Decision D-13 (full MCP mutation set; agents review, humans finalize). Product scope AC-12 and AC-13.

**Independent Test**: Over MCP, call each of the 9 mutation tools on the fixture copy. Then check the files under `.spec/` and the audit log.

**Acceptance Scenarios**:

1. **Given** default agent permissions, **When** the agent calls `spec-item-propose`, **Then** a new item exists with `status: "proposed"`, `source: "inferred"`, `createdBy.kind: "agent"`.
2. **Given** `tools/list`, **When** the client reads the names, **Then** no tool name contains `approve` or `apply`.
3. **Given** an agent without the `review` permission, **When** it calls `spec-review-add`, **Then** the result is `isError: true` with `structuredContent.error.code` `PERMISSION_DENIED`.
4. **Given** an agent with the `review` permission that just proposed a requirement with `spec-item-propose`, **When** the same agent calls `spec-review-add` on that requirement's ID, **Then** the code is `SELF_REVIEW_FORBIDDEN`.

### User Story 3 - The web UI and scripts use one HTTP API (Priority: P1)

The review UI and CI scripts call the HTTP API. Errors look the same as MCP and CLI errors.

**Why this priority**: The web review UI (spec 018) has no other way to reach the store.

**Independent Test**: Start `createPlatformServer({ root: fixtureCopy })` on port 0. Call each route in [contracts/http-routes.md](contracts/http-routes.md) with `fetch`.

**Acceptance Scenarios**:

1. **Given** a caller with a valid token for `agent:a1`, **When** it sends `GET /api/items?type=requirement`, **Then** it gets 200 and the fixture requirements.
2. **Given** a proposed requirement created by the test through `POST /api/items` and evidence added through `POST /api/evidence`, and the token of `human:reviewer-1`, **When** it sends `POST /api/items/<that id>/transition` with `action: "approve"`, a rationale and the evidence ID, **Then** it gets 200 and the item is approved.
3. **Given** the token of `agent:a1`, **When** it sends the same approve request, **Then** it gets 403 with `error.code` `HUMAN_APPROVAL_REQUIRED`. Adding `X-SpecCraft-Actor: human:reviewer-1` changes nothing.
4. **Given** `POST /api/scan`, **When** the request is sent, **Then** it gets 404 with `error.code` `NOT_FOUND`.
5. **Given** the token of `human:reviewer-1`, **When** it sends `GET /api/whoami`, **Then** it gets 200 `{ actor: { id: "reviewer-1", kind: "human" } }`.

### User Story 4 - A shared team server stays bounded (Priority: P2)

A team runs `speccraft serve --host 0.0.0.0` after each person ran `speccraft token create` (spec 010).

**Why this priority**: Decisions D-02 (optional single-team server) and D-21 (one token per person or agent).

**Independent Test**: Start the server with tokens in `agents.json` and a low rate limit. Check auth, rate limits and body limits.

**Acceptance Scenarios**:

1. **Given** `SPECCRAFT_HOST=0.0.0.0` and no actor with a `tokenHash` in `agents.json`, **When** the server starts, **Then** it throws `AUTH_REQUIRED` and does not listen.
2. **Given** tokens in `agents.json`, **When** a request has no `Authorization` header or a token whose hash is not stored, **Then** it gets 401 `AUTH_REQUIRED`, also from loopback.
3. **Given** `rateLimitLimit: 2`, **When** a caller sends a third request in the window, **Then** it gets 429 `RATE_LIMITED` with a `Retry-After` header between 1 and the window length in seconds.
4. **Given** `speccraft token revoke --actor human:reviewer-1`, **When** the next request uses the old token, **Then** it gets 401. The server reads `agents.json` on each request, so no restart is needed.

### Edge Cases

- MCP line longer than 1,000,000 bytes: reply JSON-RPC error `-32600` with `data.code: "PAYLOAD_TOO_LARGE"` (id `null` if the line could not be parsed). Keep reading the next lines.
- MCP line that is not valid JSON: reply `-32700` with id `null`.
- MCP batch arrays: not supported by protocol `2025-06-18`. Reply `-32600`.
- MCP client asks for a protocol version other than `2025-06-18`: reply with `2025-06-18`. The client decides whether to continue.
- Tool arguments that fail the input schema: tool result with `isError: true` and code `VALIDATION_FAILED`. This is not a JSON-RPC error.
- Unknown tool name: JSON-RPC error `-32602`.
- Store not initialized: every tool and every `/api/*` route except `GET /api/health` returns `STORE_NOT_INITIALIZED`. `GET /api/health` still returns 200 with `storeInitialized: false`.
- HTTP body that is not JSON: 400 `VALIDATION_FAILED`.
- HTTP known path with the wrong method: 404 `NOT_FOUND` with `details.allowed` listing the methods.
- Unexpected exception: 500 `INTERNAL` with message `Internal error`. The stack goes to stderr only.
- `X-SpecCraft-Actor` header: ignored, whatever its value (D-21).
- `Authorization` that is not `Bearer <token>`: 401 `AUTH_REQUIRED`.
- `/ui/` path that escapes `web/review/` (for example `/ui/../package.json` after decoding): 404.
- MCP writes nothing to stdout except protocol messages. All logs go to stderr.

## Requirements

### Functional Requirements

- **FR-001**: `src/mcp-server.js` MUST export `createMcpServer({ service, serviceFactory, input, output, env, log })` and speak JSON-RPC 2.0 over newline-delimited JSON, protocol version `2025-06-18`.
- **FR-002**: The MCP server MUST handle `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call`. Other methods with an id get `-32601`. Notifications without an id get no reply.
- **FR-003**: The MCP server MUST expose exactly the 19 tools in [contracts/mcp-tools.md](contracts/mcp-tools.md): 10 reads and 9 mutations. No tool approves an item or applies a change set.
- **FR-004**: Every MCP call MUST run with actor `{ kind: "agent", id }` where `id` is `SPECCRAFT_AGENT_ID` if set, else `clientInfo.name` from `initialize`, else `unknown-agent`.
- **FR-005**: Tool results MUST carry the service result as `structuredContent` and as stable JSON text in `content[0].text` (sorted keys, no indentation, from `src/stable-json.js`).
- **FR-006**: `src/http-server.js` MUST export `createHttpServer(options)` with the routes in [contracts/http-routes.md](contracts/http-routes.md). `src/platform-http.js` MUST keep exporting `createPlatformServer` and `isLoopbackAddress`, now delegating to `src/http-server.js`.
- **FR-007**: The HTTP server MUST remove `/api/scan`, `/api/reconstruct`, `/api/drift` and `/api/proposals`, and MUST NOT add aliases or a version prefix.
- **FR-008**: All HTTP and MCP errors MUST use the envelope `{ "error": { "code", "message", "details" } }` and the codes and HTTP statuses in product scope section 6.8.
- **FR-009**: The HTTP actor MUST come only from the Bearer token: `sha256` of the token, compared with each `actors[].tokenHash` in `.spec/agents.json`. The actor is `{ kind, id }` with the kind prefix removed from the `agents.json` id. `X-SpecCraft-Actor` MUST be ignored.
- **FR-010**: Every `/api` route except `GET /api/health` MUST require a valid token, from loopback too. `GET /api/health`, `GET /` and static `/ui/` files need no auth. `SPECCRAFT_TOKEN` and `PLATFORM_TOKEN` MUST NOT be read.
- **FR-011**: `startHttpServer` MUST bind to `127.0.0.1` by default and MUST refuse a non-loopback host while no actor in `agents.json` has a `tokenHash`.
- **FR-016**: `GET /api/whoami` MUST return `{ actor: { id, kind } }` for the token's actor.
- **FR-017**: `src/mcp-server.js` MUST export `listToolNames()`, returning the 19 tool names in contract order. Spec 017 uses it to write agent files.
- **FR-018**: Every HTTP mutation reply MUST be `{ result, writes, auditRecord }`, the same envelope the service returns.
- **FR-012**: A 429 reply MUST send a `Retry-After` header with whole seconds until the caller's window resets (at least 1), and the same number in `details.retryAfterSeconds`.
- **FR-013**: Mutating routes and tools MUST pass `dryRun` and `idempotencyKey` to the service. HTTP takes them from the `?dryRun=true` query and the `Idempotency-Key` header. MCP takes them from the tool arguments.
- **FR-014**: The HTTP server MUST serve files under `web/review/` at `/ui/`, and `GET /` MUST redirect 302 to `/ui/`.
- **FR-015**: The existing body limit (1,000,000 bytes, streamed) and rate limit (60 per 60 s per remote address, 10,000 buckets) defaults MUST stay.

### Key Entities

- **Tool definition**: `{ name, title, description, inputSchema, annotations: { readOnlyHint, idempotentHint, destructiveHint: false, openWorldHint: false }, permission, method }`. `permission` and `method` are internal and not sent in `tools/list`.
- **Route definition**: `{ method, pattern, auth, handler(ctx) }` where `ctx = { service, params, query, body, headers, mutation: { dryRun, idempotencyKey } }`.

## Success Criteria

- **SC-001**: `test/mcp-server.test.js` passes, covering AC-03 and AC-04 of the product scope.
- **SC-002**: `test/http-server.test.js` calls every route in the route table at least once and checks status and error codes.
- **SC-003**: `test/platform-http.test.js` no longer calls a removed route, and its auth, junction, body-limit and rate-limit checks still pass.
- **SC-004**: An MCP read on the fixture has p95 under 500 ms (checked again on 10k files by spec 019's benchmark).
- **SC-005**: `npm test` passes.
