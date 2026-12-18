# Feature Specification: Token expiry

**Feature Branch**: `026-token-expiry`
**Created**: 2026-12-18
**Status**: Built 2026-12-18
**Scope**: decision D-49 in [product scope](../../docs/product-scope.md); finding 8 of the [decision review](../../docs/decision-review-2026-12-18.md); actor tokens in [spec 010 contract §8](../010-cli/contracts/cli-commands.md#8-actor-tokens-srcactor-tokensjs); HTTP auth in [spec 011](../011-mcp-http-adapters/spec.md)

## Why

HTTP tokens never expire (product scope §6.5). Whoever holds a human token acts as that human until someone runs `token revoke`. On loopback that is the same trust as the local CLI. On the optional team server, bound to a network address, a leaked token keeps working indefinitely, and nothing tells the owner that an old token is still live.

## User Scenarios & Testing

### User Story 1 - Tokens stop working after a set time (Priority: P1)

A tech lead runs `speccraft token create --actor human:ana --kind human`. The token works for 90 days, then every HTTP request with it gets `401 AUTH_REQUIRED`. `--expires 30` makes it 30 days.

**Acceptance Scenarios**:

1. **Given** a token created with the default, **When** the clock is 89 days later, **Then** an HTTP request with it succeeds; **When** it is 90 days later, **Then** the request gets 401 `AUTH_REQUIRED` with the same message as an unknown token.
2. **Given** `--expires 0`, `--expires 3651` or `--expires 2.5`, **Then** the command fails with `VALIDATION_FAILED`, path `expires`, and writes nothing.

### User Story 2 - The owner sees old and expiring tokens (Priority: P1)

`speccraft token list` shows each token's expiry. `speccraft doctor` warns about tokens that have expired, expire within 14 days, or were created before this feature and have no expiry. The warning does not change the `doctor` exit code.

**Acceptance Scenarios**:

1. **Given** one expired token, one expiring in 10 days and one without an expiry, **When** `doctor` runs, **Then** the `tokens` check has `level: "warning"`, names the three actors in `details`, the report `ok` is still `true` and the exit code is 0.
2. **Given** only tokens expiring more than 14 days ahead, **Then** the `tokens` check is `ok: true`.

### User Story 3 - Existing stores keep working (Priority: P1)

A store whose `agents.json` has tokens without an expiry still validates, and those tokens still work, so upgrading does not lock anyone out. `doctor` asks the owner to recreate them.

## Requirements

- **FR-001**: `createToken(root, { actor, kind, expiresInDays = 90 })` stores `tokenExpiresAt = now + expiresInDays × 24 h` (ISO 8601) next to `tokenHash`. `expiresInDays` is an integer from 1 to 3650; anything else is `VALIDATION_FAILED`, path `expires`. The result is `{ actor, token, expiresAt }`. The `token.create` audit record has `details: { actor, expiresAt }`.
- **FR-002**: CLI `token create` takes `--expires <days>`, default 90. It prints the token on stdout as today; stderr adds the expiry date.
- **FR-003**: `findActorByToken(root, token, { now })` returns `null` for a matching entry whose `tokenExpiresAt` is at or before `now`. The HTTP adapter passes its clock. The 401 response is identical to an unknown token, so it does not reveal that the token once existed.
- **FR-004**: An entry with `tokenHash` and no `tokenExpiresAt` (created before this spec) is accepted and never expires.
- **FR-005**: `revokeToken` removes `tokenExpiresAt` with `tokenHash`.
- **FR-006**: `listTokens(root, { clock })` adds `expiresAt` (`null` when there is no token or no expiry) and `expired` (boolean). CLI `token list` appends `expires <date>`, `expired <date>` or `no expiry` to a row that has a token.
- **FR-007**: `validateAgents` accepts an optional `tokenExpiresAt` timestamp on an actor.
- **FR-008**: `doctor` adds a `tokens` check. With no token that is expired, expires within 14 days, or has no expiry, it is `{ ok: true, message: "ok" }`. Otherwise it is `{ ok: false, level: "warning", message, details: { expired, expiringSoon, noExpiry } }`, each an array of actor IDs. A check with `level: "warning"` does not make the report's `ok` false and does not change the exit code. The CLI prints it as `warn  tokens  <message>`. If `agents.json` cannot be read, the check is `ok: true` with message `skipped: agents.json unreadable`, because `files-valid` already fails.
- **FR-009**: The non-loopback bind check (spec 011 FR-011) is unchanged: it still needs at least one actor with a token.

## Success Criteria

- **SC-001**: `npm test` passes, with tests for each acceptance scenario.
- **SC-002**: No token, token hash or expiry is written to logs; the token itself is still shown once.

## Out of scope

Refresh or rotation commands (create a new token instead), per-actor default lifetimes, and expiry for the CLI, which uses the local actor and no token.
