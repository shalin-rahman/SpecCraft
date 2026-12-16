# Implementation Plan: MCP and HTTP adapters

**Branch**: `011-mcp-http-adapters` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)
**Status**: Implemented 2026-12-16; see tasks.md

## Summary

Add `src/mcp-server.js` (stdio JSON-RPC, 19 tools) and `src/http-server.js` (new route table). Both are thin adapters over `createSpecService` from spec 009. `src/platform-http.js` becomes a wrapper that keeps its old exports. `src/server.js` and the CLI `serve` and `mcp` commands start them.

## Technical Context

- **Runtime**: Node.js 22+ (D-25), ES modules, no new runtime packages. The MCP server is written by hand. Do not add `@modelcontextprotocol/sdk`.
- **Tests**: `node --test` through `npm test`. Tests use `test/helpers/spec-fixture.js` (`copyFixture()` returns `{ dir, cleanup }`, where `dir` holds a copy of `test/fixtures/membership-app`; spec 009 task T001 creates it).
- **Service**: `createSpecService({ root, clock, actor })` from `src/spec-service.js`. Every method returns a value or throws `SpecError` from `src/spec-errors.js`.
- **Errors**: `SpecError { code, message, details }`. `ERROR_CODES[code].httpStatus` gives the HTTP status from product scope section 6.8.
- **Stable output**: `stableStringify(value)` from `src/stable-json.js` (sorted keys, no spaces).

## Constitution and Project Rules Check

- Adapters hold no business rules. Lifecycle, permissions and self-review checks live in the service (spec 009). Passes.
- Repository content is untrusted. Path inputs go through `resolveInsideRoot` in the service. Passes.
- Inferred knowledge is never promoted by an agent. There is no approve or apply tool. Passes.
- Route removal is an intentional breaking change, recorded as D-15. Doc updates are listed in tasks for the docs owner. Passes.

## Design

### Module layout

| File | Change | Exports |
|---|---|---|
| `src/json-schema-lite.js` | new | `validateAgainstSchema(schema, value) → string[]` |
| `src/mcp-tools.js` | new | `TOOLS` (array of tool definitions), `toolByName(name)` |
| `src/mcp-server.js` | new | `createMcpServer({ service, serviceFactory, input, output, env, log })`, `PROTOCOL_VERSION`, `listToolNames()` (returns `TOOLS.map((t) => t.name)`) |
| `src/http-routes.js` | new | `ROUTES` (array of route definitions), `matchRoute(method, pathname)` |
| `src/http-server.js` | new | `createHttpServer(options)`, `startHttpServer(options)`, `parseBearer(header)` |
| `src/platform-http.js` | rewrite | `createPlatformServer(options)`, `isLoopbackAddress(address)` (unchanged signature) |
| `src/audit-rate-limit.js` | edit | add `RateLimiter.prototype.retryAfterMs(key, now)` |
| `src/server.js` | edit | read `SPECCRAFT_HOST`, `SPECCRAFT_PORT`, `PORT`; call `startHttpServer` |
| `src/cli.js` | edit | `serve` and `mcp` commands call the starters above |

### json-schema-lite

Supports only what the tool schemas use: `type` (`object`, `string`, `integer`, `number`, `boolean`, `array`), `properties`, `required`, `additionalProperties: false`, `enum`, `pattern`, `minLength`, `maxLength`, `minimum`, `maximum`, `items`, `maxItems`. Each error string is `"<json-pointer>: <reason>"`, for example `"/id: does not match pattern ^[A-Z]+-[0-9]{4,}$"`. Unknown keywords are ignored. Order of errors follows property order in the schema.

### MCP server

- `input` is a readable stream (default `process.stdin`), `output` a writable stream (default `process.stdout`), `log(line)` writes to stderr.
- Read with `readline.createInterface({ input, crlfDelay: Infinity })`. Before `JSON.parse`, check `Buffer.byteLength(line) > 1_000_000`. Empty lines are skipped.
- One message is handled at a time, in order. A queue (`let chain = Promise.resolve()`) keeps replies in request order.
- State: `initialized` (false until the `initialize` request succeeds), `actorId`.
- `initialize` result:

```json
{
  "protocolVersion": "2025-06-18",
  "capabilities": { "tools": { "listChanged": false } },
  "serverInfo": { "name": "speccraft", "title": "SpecCraft", "version": "<package.json version>" },
  "instructions": "Read approved requirements with spec-requirement-get and spec-search. Propose changes; a human approves them."
}
```

- `actorId = env.SPECCRAFT_AGENT_ID || params.clientInfo?.name || "unknown-agent"`. The id is cut to 64 chars and characters outside `[A-Za-z0-9._@-]` become `-`.
- After `initialize`, the server builds the service once: `serviceFactory({ actor: { kind: "agent", id: actorId } })`. When `service` is passed directly (tests), it is used as is.
- Any request other than `initialize` and `ping` before `initialize` returns error `-32002` with message `Server not initialized`.
- `tools/list` returns `{ tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ...) }`. No pagination; `nextCursor` is absent.
- `tools/call` flow:
  1. `toolByName(params.name)`; missing → JSON-RPC error `-32602`, message `Unknown tool: <name>`.
  2. `validateAgainstSchema(tool.inputSchema, params.arguments ?? {})`; errors → tool result with `isError: true`, `error.code: "VALIDATION_FAILED"`, `details.errors` = the list.
  3. `result = await tool.call(service, args)`.
  4. Success → `{ content: [{ type: "text", text: stableStringify(result) }], structuredContent: result, isError: false }`.
  5. `SpecError` → `{ content: [{ type: "text", text: stableStringify(envelope) }], structuredContent: envelope, isError: true }` where `envelope = { error: { code, message, details } }`.
  6. Other error → same as 5 with code `INTERNAL`, message `Internal error`. Stack to `log`.
- JSON-RPC errors use `{ jsonrpc: "2.0", id, error: { code, message, data? } }`. Codes: `-32700` parse error, `-32600` invalid request (missing `jsonrpc: "2.0"`, batch array, line too large), `-32601` method not found, `-32602` invalid params, `-32002` not initialized.
- `output.write(JSON.stringify(msg) + "\n")`. Use plain `JSON.stringify` for the envelope; only `content[0].text` must be stable.
- `close()` closes the readline interface. The returned object is `{ close, done }` where `done` is a promise that resolves when input ends.

### HTTP server

- `createHttpServer({ root, env = process.env, clock, maxBodyBytes = 1_000_000, rateLimitLimit = 60, rateLimitWindowMs = 60_000, rateLimitMaxEntries = 10_000, serviceFactory, uiDir })` returns an `http.Server` (not listening).
  - `serviceFactory` defaults to `(actor) => createSpecService({ root, clock, actor })`.
  - `uiDir` defaults to `<repo>/web/review`, computed from `import.meta.url`.
- Request order:
  1. Parse URL with `new URL(req.url, "http://localhost")`.
  2. `GET /` → 302 `Location: /ui/`.
  3. `GET /ui/*` → static file (no auth, no rate limit).
  4. Rate limit by `req.socket.remoteAddress`. On deny: 429, header `Retry-After: <s>`, body error `RATE_LIMITED`, `details.retryAfterSeconds: <s>`, where `s = Math.max(1, Math.ceil(limiter.retryAfterMs(key, now) / 1000))`.
  5. `matchRoute`. Unknown path → 404 `NOT_FOUND`. Known path, wrong method → 404 `NOT_FOUND`, `details.allowed`.
  6. Auth, unless `route.auth === false`. `token = parseBearer(req.headers.authorization)`; `null` → 401 `AUTH_REQUIRED`. Then `findActorByToken(root, token)` from `src/actor-tokens.js` (spec 010): it reads `.spec/agents.json` on every request, hashes the token with sha256 and compares it with each `tokenHash` using `timingSafeEqual`. No match → 401 `AUTH_REQUIRED`, `details: {}` (never echo the token). Loopback gets no bypass.
  7. Actor: the matched entry, as `{ kind, id: entry.id.slice(kind.length + 1) }`. `X-SpecCraft-Actor` is never read.
  8. Body: only for POST, PATCH. Stream with the existing limit logic → 413 `PAYLOAD_TOO_LARGE`. Empty body → `{}`. Bad JSON or non-object → 400 `VALIDATION_FAILED`.
  9. `mutation = { dryRun: query.get("dryRun") === "true", idempotencyKey: req.headers["idempotency-key"] || undefined }`.
  10. `const { status, body } = await route.handler(ctx)`; write JSON with `content-type: application/json; charset=utf-8` and `cache-control: no-store`.
  11. Catch `SpecError` → `ERROR_CODES[code].httpStatus`, envelope. Catch other → 500 `INTERNAL`.
- Static files: decode the path, `path.resolve(uiDir, rel)`, reject if not inside `uiDir` (use `resolveInsideRoot` from `src/path-guard.js`, catching its error → 404). `/ui/` maps to `index.html`. Content types: `.html` `text/html; charset=utf-8`, `.js` `text/javascript; charset=utf-8`, `.css` `text/css; charset=utf-8`, `.svg` `image/svg+xml`, `.json` `application/json`, others `application/octet-stream`. Add header `content-security-policy: default-src 'self'`. Missing → 404 plain envelope.
- `startHttpServer({ host = env.SPECCRAFT_HOST || "127.0.0.1", port = Number(env.SPECCRAFT_PORT || env.PORT || 8787), ...rest })`:
  - If host is not `127.0.0.1`, `::1` or `localhost` and `loadAgents(root)` has no actor with `tokenHash`, throw `new SpecError("AUTH_REQUIRED", "Run speccraft token create before binding to a non-loopback host", { host })`.
  - Returns a promise of `{ server, url }` after `listen`.
- `parseBearer(header)`: `/^Bearer ([A-Za-z0-9_-]{20,200})$/` → the token; anything else → `null`.
- `GET /api/whoami` handler: `{ status: 200, body: { actor: ctx.actor } }`; no service call.

### Rate limiter change

`RateLimiter.retryAfterMs(key, now = Date.now())`: if no bucket, return 0. Else return `Math.max(0, bucket.startedAt + this.windowMs - now)`. Do not change `allow`.

### platform-http.js

```js
export { isLoopbackAddress } from "./http-server.js"; // move the function, keep the export
export function createPlatformServer(options = {}) {
  const { maxProposals, ...rest } = options; // maxProposals is ignored now
  return createHttpServer({ root: options.root ?? process.env.SPECCRAFT_ROOT ?? process.env.PLATFORM_REPOSITORY_ROOT ?? process.cwd(), ...rest });
}
```

Search consumers first: `src/server.js`, `test/platform-http.test.js`. No other importer exists today.

`src/platform-services.js` loses its only HTTP consumer. Do not delete it. Its tests still run.

### Mapping table

The CLI, MCP and HTTP mapping is in [contracts/http-routes.md](contracts/http-routes.md#cli-mcp-http-mapping).

## Risks

- Clients that call `/api/scan` and the other removed routes break. This is the accepted D-15 change. Docs that list them must be updated (see T053).
- Hand-written MCP may drift from the spec. Mitigation: T010 and T014 check message shapes against the `2025-06-18` fields named in this plan, and T052 runs a smoke test with a real client if one is installed (manual).

## Project Structure

```text
src/json-schema-lite.js      new
src/mcp-tools.js             new
src/mcp-server.js            new
src/http-routes.js           new
src/http-server.js           new
src/platform-http.js         rewrite (wrapper)
src/audit-rate-limit.js      add retryAfterMs
src/server.js                env-driven host/port
src/cli.js                   serve, mcp commands
test/json-schema-lite.test.js new
test/mcp-tools.test.js        new
test/mcp-server.test.js       new
test/http-server.test.js      new
test/platform-http.test.js    rewrite 4 tests
test/infrastructure-modules.test.js add retryAfterMs tests
web/review/                   created by spec 018; until then /ui/ returns 404
```
