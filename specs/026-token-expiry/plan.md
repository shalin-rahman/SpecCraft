# Implementation Plan: Token expiry

**Branch**: `026-token-expiry` | **Date**: 2026-12-18 | **Spec**: [spec.md](spec.md)

## Summary

Store an expiry next to each token hash, reject expired tokens in `findActorByToken`, show expiry in `token list`, and add a warning-level `tokens` check to `doctor`.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+
**Dependencies**: none new
**Verification**: `npm test`

## Steps

1. `src/spec-schema.js`, `validateAgents`: `tokenExpiresAt` optional timestamp; add it to the known keys (FR-007).
2. `src/actor-tokens.js`:
   - `createToken`: validate `expiresInDays` (FR-001), set `entry.tokenExpiresAt`, return `expiresAt`, add it to the audit details.
   - `revokeToken`: drop `tokenExpiresAt` too (FR-005).
   - `listTokens(root, { clock })`: `expiresAt`, `expired` (FR-006).
   - `findActorByToken(root, token, { now = new Date() })`: skip an expired entry (FR-003, FR-004). Keep the constant-time comparison over every entry.
   - Export `tokenExpiryState(entry, now)` → `"none" | "no-expiry" | "expired" | "soon" | "ok"`, used by `listTokens` and `doctor`.
3. `src/http-server.js`: pass `{ now: clock ? clock() : new Date() }` (FR-003).
4. `src/cli.js`: `token create` option `--expires` (string, parsed as an integer; FR-002); pass the CLI clock to `listTokens`. `src/cli-format.js`: `token-create` stderr line with the date; `token-list` expiry column; `formatDoctor` prints `warn` for `level: "warning"` (FR-008).
5. `src/spec-service.js`, `doctor`: `tokens` check; report `ok` ignores warning checks (FR-008). `doctorExitCode` is unchanged, since `tokens` is not in its lists.
6. Docs: spec 010 contract §8 and the doctor output row; product scope §6.5; user guide token section; CHANGELOG.
7. Tests in `test/actor-tokens.test.js`, `test/http-server.test.js`, `test/cli.test.js`, `test/spec-service.test.js`, `test/spec-schema.test.js`.

## Risks

- A client that checks `doctor` `ok` keeps working, because warnings do not set it false. A client that compares the list of check names exactly sees one more name.
- The `token create` result gains `expiresAt`; the CLI prints only the token on stdout, so scripts that capture it are unchanged.
