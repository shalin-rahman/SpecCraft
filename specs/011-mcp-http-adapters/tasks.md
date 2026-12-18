# Tasks: MCP and HTTP adapters

**Input**: [spec.md](spec.md), [plan.md](plan.md), [contracts/mcp-tools.md](contracts/mcp-tools.md), [contracts/http-routes.md](contracts/http-routes.md)
**Status**: Implemented 2026-12-16; see tasks.md
**Prerequisites**: specs 008 and 009 are done (`src/spec-service.js`, `src/spec-errors.js`, `src/stable-json.js`, `test/helpers/spec-fixture.js` from spec 009 task T001 exist). Methods from 012 to 017 may land later; their tools and routes are added with a test that is skipped (`test.skip`) until the method exists, then enabled.

Each task names its test as `file` › `test name` → assertion.

## Analysis (2026-12-16)

Checked against the code before implementation. Resolutions apply to the tasks below.

| # | Finding | Resolution |
| --- | --- | --- |
| A1 | `stableStringify` in `src/stable-json.js` writes 2-space indent and a trailing newline (it is the `.spec/` file format). FR-005 and contract §5 want compact text | Add `stableStringifyCompact(value)` to `src/stable-json.js` (same key order, no whitespace). `content[0].text` uses it |
| A2 | `ERROR_CODES[code]` has `http`, not `httpStatus`. `SpecError` has `httpStatus` | Adapters read `error.httpStatus`; tests compare with `ERROR_CODES[code].http` |
| A3 | `updateItem` takes no `expectedVersion` (spec 009 contract §4). Contract 4.12, the PATCH route and T041 need a stale version to give `VERSION_CONFLICT` | Add optional `options.expectedVersion` to `updateItem` in the service: when given and not equal to the stored version, `VERSION_CONFLICT` with `details: { target, baseVersion, currentVersion }`. Omitted means no check, so CLI `edit` is unchanged. Spec 009 contract updated |
| A4 | Some tool schema limits are looser than the service: `spec-search` `q` 500 vs 200, `spec-impact` `paths` 200 vs 100, `spec-sync-run` `paths` 1000 vs 100, `spec-context-build` `budget` minimum 256 vs 200 | Schemas use the service limits, so a schema pass is not followed by a service `VALIDATION_FAILED` for the same rule |
| A5 | `spec-context-build` `target` allows a code ref or path, but `buildContext` accepts only item IDs | Schema uses `ItemId` |
| A6 | `getItem` already returns `{ item, links }`; wrapping it again would give `{ item: { item } }` | `spec-requirement-get` and `spec-item-get` pass the `getItem` result through. `spec-item-get` wraps `LINK-` and `CS-` records as `{ item }` |
| A7 | `getProject` returns `{ project, counts: { byType, byStatus }, links, changesets, agents }`, not the shape in contract 4.1 | Passed through unchanged (contract §2: `structuredContent` is the service return value) |
| A8 | Spec 017 methods are still service stubs that throw `INTERNAL` | Routes are registered; they answer 500 `INTERNAL` with the stub message until spec 017 lands |
| A9 | `POST /api/init` needs a token, and tokens live in `.spec/agents.json`, so it cannot be called on a store with no `agents.json` | Route removed 2026-12-18 (D-43, supersedes D-37). Before that: kept as specified (D-29); `speccraft init` is the way to create a store |

## Phase 1: Schema validator

- [x] T001 Create `src/json-schema-lite.js` with `validateAgainstSchema(schema, value)` as in plan.md "json-schema-lite".
  - `test/json-schema-lite.test.js` › `accepts a valid object` → returns `[]`.
  - › `reports missing required property` → `["/id: is required"]`.
  - › `rejects unknown property when additionalProperties is false` → one error naming `/extra`.
  - › `checks pattern, enum, minLength, maxLength, minimum, maximum, maxItems` → one error per broken rule, pointer correct (`/limit`, `/paths`).
  - › `checks integer vs number` → `1.5` fails `integer`, passes `number`.
  - › `validates array items with pointer index` → `"/paths/1: …"`.

## Phase 2: Tool definitions

- [x] T002 Create `src/mcp-tools.js` with the shared sub-schemas (contract section 2), inlined at build time.
- [x] T003 Add the 10 read tools (contract 4.1–4.10) to `TOOLS`, each `{ name, title, description, inputSchema, annotations, permission, method, call(service, args) }`.
- [x] T004 Add the 9 mutation tools (contract 4.11–4.19). `call` splits `dryRun` and `idempotencyKey` out of `args` and passes them as the last argument.
- [x] T005 Export `toolByName(name)`.
  - `test/mcp-tools.test.js` › `defines exactly 19 tools with unique names` → length 19, `new Set(names).size === 19`.
  - › `names use kebab-case and the spec- prefix` → every name matches `^spec-[a-z-]+$`.
  - › `toolByName returns undefined for an unknown name` → `toolByName("spec-nope") === undefined`.
  - › `no tool approves or applies` → no name contains `approve` or `apply`.
  - › `read tools are read-only` → the 10 read tools have `readOnlyHint: true`; the others `false`.
  - › `every schema forbids extra properties` → every `inputSchema.additionalProperties === false`.
  - › `spec-item-propose forces source inferred` → with a fake service that records calls, `createItem` receives `source: "inferred"` and `confidence: 0.5`.
  - › `spec-review-add routes CS- targets to reviewChangeset` → fake service: `CS-0001` calls `reviewChangeset`, `REQ-0001` calls `addReview`.
  - › `spec-impact needs exactly one of id or paths` → `call` with both throws `SpecError` `VALIDATION_FAILED`.
  - › `spec-evidence-add has no human-note kind` → `kind` enum lacks `human-note`.

## Phase 3: MCP server

- [x] T006 Create `src/mcp-server.js`: line reader, size check, JSON-RPC envelope, request queue (plan.md "MCP server").
- [x] T007 Implement `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call` and the error codes.
- [x] T008 Add actor selection and `serviceFactory` call after `initialize`.
- [x] T009 Add the `mcp` command to `src/cli.js`: `createMcpServer({ serviceFactory: ({ actor }) => createSpecService({ root: ctx.root, actor }), input: process.stdin, output: process.stdout, env: process.env, log: (l) => process.stderr.write(l + "\n") })`. Exit 0 when `done` resolves. `ctx.root` is the root from spec 010 contract §2, so `--root` and the walk-up apply.

Tests in `test/mcp-server.test.js`. In-process tests use `PassThrough` streams and a helper `rpc(server, msg)` that writes a line and reads one reply line.

- [x] T010 › `initialize returns protocol 2025-06-18 and tools capability` → `result.protocolVersion === "2025-06-18"`, `result.capabilities.tools.listChanged === false`, `serverInfo.name === "speccraft"`.
- [x] T011 › `rejects requests before initialize` → `tools/list` first gives `error.code === -32002`.
- [x] T012 › `parse error, invalid request and batch` → bad JSON gives `-32700` with `id: null`; `{"id":1}` gives `-32600`; `[{…}]` gives `-32600`.
- [x] T013 › `oversized line returns -32600 with PAYLOAD_TOO_LARGE and keeps reading` → a 1,000,001-byte line gets `error.data.code === "PAYLOAD_TOO_LARGE"`, then `ping` still answers `{}`.
- [x] T014 › `tools/list matches the contract` → 19 tools; each has `name`, `title`, `description`, `inputSchema.type === "object"`, `annotations`; none has `permission`, `method` or `call`.
- [x] T015 › `unknown tool is -32602` → `tools/call` `{ name: "spec-nope" }` gives `error.code === -32602`.
- [x] T016 › `schema failure is a tool error` → `spec-requirement-get {}` gives `result.isError === true`, `structuredContent.error.code === "VALIDATION_FAILED"`, `details.errors` contains `"/id: is required"`.
- [x] T017 › `reads approved requirement` (AC-03) → on `copyFixture()`, `spec-requirement-get { id: "REQ-0001" }` gives `isError: false`, `structuredContent.item.status === "approved"`, and `JSON.parse(content[0].text)` deep-equals `structuredContent`.
- [x] T018 › `two agents get byte-identical requirement JSON` (AC-04) → spawn `node bin/speccraft.js mcp` twice with `cwd` = fixture copy, client names `agent-a` and `agent-b`; `content[0].text` strings are `===`.
- [x] T019 › `agent proposal is proposed and inferred` → `spec-item-propose` requirement gives `result.status === "proposed"`, `source === "inferred"`, `createdBy` `{ kind: "agent", id: "agent-a" }`; the file exists under `.spec/items/requirement/`.
- [x] T020 › `SPECCRAFT_AGENT_ID overrides clientInfo.name` → with `env.SPECCRAFT_AGENT_ID = "ci-bot"`, `createdBy.id === "ci-bot"`.
- [x] T021 › `review without permission is denied` → default agent permissions; `spec-review-add` on `REQ-0001` gives `error.code === "PERMISSION_DENIED"`.
- [x] T022 › `self review is forbidden` → write `.spec/agents.json` giving `agent-a` `["read", "propose", "review"]`; propose an item, then `spec-review-add` on it gives `SELF_REVIEW_FORBIDDEN`.
- [x] T023 › `dry run writes nothing` → `spec-item-propose` with `dryRun: true` gives `writes.length > 0`, `auditRecord === null`, and the item count in `.spec/items/requirement/` is unchanged.
- [x] T023a › `listToolNames returns the 19 kebab-case names` → length 19, every name matches `^spec-[a-z]+(-[a-z]+)*$`, order equals contract order.
- [x] T024 › `uninitialized store returns STORE_NOT_INITIALIZED` → on an empty temp dir, `spec-project-get` gives `isError: true`, code `STORE_NOT_INITIALIZED`.
- [x] T025 › `stdout carries only protocol messages` → spawn the CLI, send `initialize` and one bad call; every stdout line parses as JSON with `jsonrpc === "2.0"`.

## Phase 4: HTTP server

- [x] T026 Add `RateLimiter.prototype.retryAfterMs(key, now)` to `src/audit-rate-limit.js`.
  - `test/infrastructure-modules.test.js` › `retryAfterMs returns time left in window` → limit 1, window 1000; `allow("a", 0)`, `allow("a", 0)`; `retryAfterMs("a", 250) === 750`.
  - › `retryAfterMs is 0 for unknown key and after the window` → `retryAfterMs("b", 0) === 0`; `retryAfterMs("a", 5000) === 0`.
- [x] T027 Create `src/http-routes.js` with `ROUTES` and `matchRoute` (contract section 3), all routes in contract section 2.
- [x] T028 Create `src/http-server.js` with `createHttpServer`, `startHttpServer`, `parseBearer`, moving `isLoopbackAddress` from `src/platform-http.js`. Token lookup uses `findActorByToken` from `src/actor-tokens.js` (spec 010, task "actor tokens"). Delete the old shared-token digest helper.
- [x] T029 Rewrite `src/platform-http.js` as the wrapper in plan.md. Update `src/server.js` to call `startHttpServer()` and print `SpecCraft listening on <url>` to stderr. Add `serve [--host] [--port]` to `src/cli.js`.

Tests in `test/http-server.test.js`. Each test starts `createHttpServer({ root: copyFixture() })` on port 0 and closes it after.

- [x] T030 › `matchRoute finds params and reports allowed methods` → `matchRoute("GET", "/api/items/REQ-0001")` gives `params.id === "REQ-0001"`; `matchRoute("PUT", "/api/items/REQ-0001")` gives `allowed` containing `GET` and `PATCH`.
- [x] T031 › `parseBearer` → `"Bearer " + 43 base64url chars` gives the token; `"Basic abc"`, `"Bearer "`, `undefined` give `null`.
- [x] T032 › `health needs no auth and reports store state` → with no `Authorization` header, `GET /api/health` is 200 with `storeInitialized: true`; on an empty dir it is `false`.
- [x] T033 › `lists fixture requirements` → `GET /api/items?type=requirement` is 200 and contains `REQ-0001`.
- [x] T034 › `human approves, agent cannot` → setup calls `createToken(root, { actor: "agent:a1", kind: "agent" })` and `createToken(root, { actor: "human:reviewer-1", kind: "human" })`. `POST /api/items` with the agent token, `POST /api/evidence`, then `POST /api/items/<id>/transition` approve with the agent token and header `X-SpecCraft-Actor: human:reviewer-1` gives 403 `HUMAN_APPROVAL_REQUIRED`; with the human token gives 200 and `result.status === "approved"`.
- [x] T035 › `removed routes are 404` → `POST /api/scan`, `/api/reconstruct`, `/api/drift`, `GET /api/proposals` each give 404 `NOT_FOUND`.
- [x] T036 › `wrong method is 404 with allowed` → `PUT /api/items` gives 404 and `details.allowed` deep-equals `["GET", "POST"]`.
- [x] T037 › `bad JSON and non-object bodies are 400` → body `{` and body `[]` each give 400 `VALIDATION_FAILED`.
- [x] T038 › `whoami returns the token actor` → human token gives 200 `{ actor: { id: "reviewer-1", kind: "human" } }`; adding `X-SpecCraft-Actor: agent:x` changes nothing.
- [x] T039 › `create returns 201, dry run 200 with no audit` → `POST /api/items` gives 201; with `?dryRun=true` gives 200, `auditRecord === null`, no new file.
- [x] T040 › `idempotency key replays and mismatches` → same key and body twice gives the same `result.id`; same key and a different body gives 409 `IDEMPOTENCY_MISMATCH`.
- [x] T041 › `PATCH on approved item returns 202 change set` → `PATCH /api/items/REQ-0001` with `expectedVersion` = current gives 202 and `result.changeset.id` matching `^CS-`; a stale version gives 409 `VERSION_CONFLICT`.
- [x] T042 › `every route in the table is reachable` → loop over `ROUTES`; for each, send a minimal valid request (fixture table in the test) and assert the status is not 404 unless the case expects `NOT_FOUND`. Covers SC-002.
- [x] T043 › `error status follows ERROR_CODES` → for `NOT_FOUND`, `VERSION_CONFLICT`, `BUDGET_TOO_SMALL`, the reply status equals `ERROR_CODES[code].httpStatus`.
- [x] T044 › `uninitialized store is 409` → empty dir, `GET /api/items` with a valid token gives 409 `STORE_NOT_INITIALIZED`.
  - › `auth is checked before store state` → empty dir, `GET /api/items` with no `Authorization` header gives 401 `AUTH_REQUIRED`, not 409.
- [x] T044a › `unknown id is 404` → `GET /api/items/REQ-9999` gives 404 `NOT_FOUND`; `GET /api/changesets/CS-9999` gives 404 `NOT_FOUND`.
- [x] T044b › `oversized body is 413` → a `POST /api/items` body of 1,000,001 bytes gives 413 `PAYLOAD_TOO_LARGE` and no file is written.
- [x] T045 › `static UI and redirect` → create a temp `uiDir` with `index.html`; `GET /` gives 302 to `/ui/`; `GET /ui/` gives 200 `text/html` with `content-security-policy`; `GET /ui/%2e%2e/package.json` gives 404.
- [x] T046 › `rate limit sends Retry-After` → `rateLimitLimit: 2, rateLimitWindowMs: 60000`; third request gives 429, header `Retry-After` is an integer in `[1, 60]`, equal to `details.retryAfterSeconds`.
- [x] T047 › `token auth` → from loopback: no header gives 401 `AUTH_REQUIRED`; a random 43-char token gives 401; the created token gives 200; after `revokeToken(root, { actor: "agent:a1" })` the same token gives 401 without restart. `env: { PLATFORM_TOKEN: "p1" }` with `Bearer p1` gives 401. The 401 body does not contain the sent token.
- [x] T048 › `refuses non-loopback host without tokens` → `startHttpServer({ root, host: "0.0.0.0", port: 0 })` with no `tokenHash` in `agents.json` rejects with code `AUTH_REQUIRED`; after `createToken` it listens.
- [x] T049 › `unexpected error is 500 INTERNAL without stack` → `serviceFactory` returns a service whose `listItems` throws `new Error("boom")`; reply is 500, `error.message === "Internal error"`, body has no `boom`.
- [x] T049a › `mutation replies use the service envelope` → for every mutating POST, PATCH or DELETE route in `ROUTES` that returned 2xx in T042, the body has exactly the keys `result`, `writes`, `auditRecord`. Skip the read-only POST routes `/api/impact`, `/api/context`, `/api/verify` and `/api/providers/complete`.

## Phase 5: Old HTTP tests

- [x] T050 Rewrite the 4 tests in `test/platform-http.test.js`:
  - `"HTTP scan, reconstruction, context, drift, and proposal routes expose reference behavior"` → rename to `HTTP item, context and removed routes`. Use `createPlatformServer({ root: copyFixture() })`. Assert `GET /api/items/REQ-0001` is 200, `POST /api/context { target: "REQ-0001" }` is 200, `POST /api/scan` is 404.
  - `"HTTP API applies loopback and configured-token authentication"` → rename to `HTTP API requires a per-actor token`. Replace the `PLATFORM_TOKEN` setup with `createToken`; assert loopback with no token gets 401 on `GET /api/project` and 200 with the token.
  - `"rejects a repository junction whose canonical target escapes the configured root"` → call `POST /api/impact { paths: ["<junction>/x.js"] }`; assert 400 `PATH_OUTSIDE_ROOT`.
  - `"HTTP API bounds chunked bodies, caller-controlled rate keys, and proposal state"` → rename to `HTTP API bounds chunked bodies and caller-controlled rate keys`. Keep the body and rate-key checks on `POST /api/items`. Drop the proposal-state part (`maxProposals` is ignored).

## Phase 6: Verify and converge

- [x] T051 Run `npm test`. All tests pass. Record the count in this file.
- [x] T052 Manual: if Claude Code or another MCP client is installed, add `{ "command": "node", "args": ["<repo>/bin/speccraft.js", "mcp"] }` with `cwd` set to a fixture copy, list tools and call `spec-requirement-get REQ-0001`. Note the result here. Skip if no client is installed and say so.
- [x] T053 Hand-off list for the docs owner (do not edit in this feature unless asked): `docs/platform-specification.md` lines 87-97, `docs/user-guide.md` lines 30-82, `docs/workspace-setup.md` line 39, `docs/provider-specification.md` lines 52-53 still describe removed routes. Report this list in the PR description.
- [x] T054 Report that `src/platform-services.js` has no HTTP consumer now. Do not delete it.

## Status (2026-12-16)

- 58 of 58 tasks done. `npm test`: 800 tests, 800 pass at T051; 801 after the follow-up below. Before this work the suite was flaky under load (`list 1000 items` in `test/spec-store.test.js` once took 2137 ms against its 2000 ms limit; `durable audit records survive reload and verify` failed once and passes alone); neither failed in the final runs.
- Code: new `src/json-schema-lite.js`, `src/mcp-tools.js`, `src/mcp-server.js`, `src/http-routes.js`, `src/http-server.js`. `src/platform-http.js` is now a wrapper; `src/server.js` calls `startHttpServer`; `src/cli.js` has `serve` and `mcp`; `src/audit-rate-limit.js` has `retryAfterMs`; `src/stable-json.js` has `stableStringifyCompact` (A1); `src/spec-service.js` `updateItem` takes `expectedVersion` (A3).
- Tests: new `test/json-schema-lite.test.js`, `test/mcp-tools.test.js`, `test/mcp-server.test.js`, `test/http-server.test.js`; `test/platform-http.test.js` rewritten (T050); additions in `test/infrastructure-modules.test.js`, `test/stable-json.test.js` and `test/spec-service.test.js`.
- Spec 016 T012 (`spec-impact`, `spec-trace`) is done here, with its three named tests in `test/mcp-server.test.js`.

Changes from the contracts, beyond A1-A9:

- `spec-item-list` and `spec-findings-list` also take `limit` and `cursor`. Both service methods page their results and return `nextCursor`; without these an agent could not read past the first page.
- `spec-link-propose` has no `confidence` property. `createLink` sets link source and confidence from the actor and ignores a passed value, so accepting it would be misleading.
- `serviceFactory` takes `{ actor }` in both adapters (the plan wrote `(actor)` for HTTP).
- `GET /ui` redirects to `/ui/` like `GET /`.

## Follow-up (2026-12-16)

| Item | Result |
| --- | --- |
| T052 | Run with Claude Code 2.1.348 in headless mode (`claude -p`) on a fixture copy, with the server given through a one-off `--mcp-config` file and `--strict-mcp-config`, so no saved client config was read or changed. The client listed 19 speccraft tools, and `spec-requirement-get REQ-0001` returned id REQ-0001, status `approved`, title "Close membership with zero balance and officer approval", matching the fixture file |
| T053 | Updated at the owner's request: `README.md`, `docs/platform-specification.md`, `docs/user-guide.md` (new sections "Start the HTTP API", "Call the HTTP API", "Connect an agent over MCP"), `docs/workspace-setup.md` and `docs/threat-model.md`. `docs/provider-specification.md` needed no change; its two provider routes still exist |
| T054 | `src/platform-services.js` has no HTTP consumer now. Its tests still run; it was not deleted |
| SC-004 | Fixture only: 50 calls per tool through a spawned `speccraft mcp` process gave p95 of 3.3 ms (`spec-requirement-get`), 16.0 ms (`spec-search`), 1.7 ms (`spec-item-list`), 7.4 ms (`spec-trace`), 21.8 ms (`spec-context-build`) and 14.6 ms (`spec-impact`), against a 500 ms target. The 10,000-file run stays with spec 019's benchmark |
| Store lock on Windows | Found while checking the flaky `durable audit records survive reload and verify` test: on Windows, `FileJobQueue.withLock` could fail with `EPERM` when it tried to create the lock file just after another holder deleted it. The `.spec/.lock` store lock uses the same code (D-30), so concurrent HTTP writes could fail with 500. `src/file-job-queue.js` now treats `EPERM` and `EACCES` from the exclusive create as contention on Windows only (`isPendingDelete`) and retries within the existing timeout; other platforms still fail at once. Under 8-way parallel load the test failed 2 of 144 runs before the change and 0 of 144 after. The exact trigger (likely a scanner briefly holding the new file) could not be reproduced on demand, so the regression test covers only the platform rule |
| `list 1000 items` timing (spec 008 SC-002) | Moved to `npm run bench` as `storeWriteListMs` on 2026-12-17, at the owner's request; see spec 019 task T013. Earlier note: not changed. Alone it takes about 1.2 s against the 2 s limit; it went over (2137 ms) only while the whole suite ran in parallel. Changing the criterion, or moving it to the spec 019 benchmark, is the owner's decision |
