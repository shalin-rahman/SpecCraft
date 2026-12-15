# Implementation Plan: Item lifecycle and service layer

**Branch**: `009-item-lifecycle` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md) | **Contract**: [contracts/service.md](contracts/service.md)
**Status**: Implemented, 2026-12-16

## Summary

Add the service every interface calls (`src/spec-service.js`), a pure lifecycle module, agent permissions, and two shared helpers (redaction and path guard). The service builds on the spec 008 store and does all cross-file checks.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+ (D-25)
**Dependencies**: Node built-ins only (`node:fs/promises`, `node:path`, `node:crypto`)
**Uses from spec 008**: `createSpecStore`, `SpecError`, `stableStringify`, `parseStoredJson`, `validateItem`, `validateLink`, `validateChangeset`, `validateAgents`, `formatId`, `typeForId`, `compareIds`, `ID_PATTERN`, `CODE_REF_PATTERN`, `ACTOR_KINDS`, `SOURCES`
**Reused code**: `KNOWLEDGE_RELATIONSHIP_TYPES` from `src/knowledge-graph.js`; the secret pattern from `src/security-review.js` line 7; the path check in `src/platform-http.js` lines 102–115
**Tests**: `node --test`; new files `test/lifecycle.test.js`, `test/spec-service.test.js`, `test/changesets.test.js`, `test/agent-permissions.test.js`, `test/redaction.test.js`, `test/path-guard.test.js`
**Verification**: `npm test`, `git diff --check`

## Decisions

1. **Lifecycle is a pure module.** `src/lifecycle.js` has no I/O. The service reads, calls it, and writes. This keeps the rules testable without a store.
2. **`transitionReviewState` in `knowledge-graph.js` is not used.** It throws plain `Error` and works on graph nodes with 13 states. The service maps item status to graph state with `toGraphReviewState` when spec 016 builds the graph. `knowledge-graph.js` stays unchanged.
3. **Reject and deprecate are human-only and use `HUMAN_APPROVAL_REQUIRED`.** Product scope §6.4 says only "approve needs a human". Letting an agent reject or deprecate an approved item would let it remove approved knowledge, which breaks decision D-13 (agents review, humans finalize). The code name is reused so clients handle one code for "a human must do this".
4. **A human may approve their own item.** Single-developer projects are the main v1 user. Self-review is refused for agents only (D-13).
5. **Human-captured evidence starts `approved`.** If evidence needed approval with evidence, the rule would loop. Agent-captured evidence starts `proposed` and needs a human approve with a rationale; evidence items are exempt from the evidence check.
6. **One service instance per actor.** `createSpecService({ root, clock, actor })`. Adapters build one per request (HTTP) or session (MCP, CLI). Creating it is cheap: no file reads until the first call.
7. **`agents.json` is read on every call.** It is small, and re-reading means a permission change works without a restart. The service never writes it; humans edit it by hand.
8. **`can(actor, permission, config)` takes the config as a third argument.** Product scope §6.5 names `can(actor, permission)`. Passing the config keeps the function pure and testable.
9. **Change set apply has no multi-file transaction.** Writes happen under the store lock in a fixed order: items and links, then the change set file, then the audit record. A crash leaves the change set `open` with targets already updated; `doctor` finds it by the `changeset` field in target history.
10. **Idempotency lives in `.spec/.cache/`.** Cache files are disposable and git-ignored. Losing the file only loses retry protection for in-flight calls.
11. **`SECRET_LITERAL_PATTERN` moves to `src/redaction.js`.** `src/security-review.js` imports it instead of defining it. The rule ID, pattern source and flags stay the same, so its tests pass unchanged.

## Module contracts

### `src/lifecycle.js`

```js
export const ACTIONS = Object.freeze({
  propose:   { from: ["draft"],    to: "proposed" },
  approve:   { from: ["proposed"], to: "approved" },
  reject:    { from: ["proposed"], to: "rejected" },
  deprecate: { from: ["approved"], to: "deprecated" },
  rework:    { from: ["rejected"], to: "draft" }
});
export const HUMAN_ONLY_ACTIONS = Object.freeze(["approve", "reject", "deprecate"]);
export const RATIONALE_ACTIONS  = Object.freeze(["approve", "reject", "deprecate"]);
export const LINK_ACTIONS = Object.freeze({
  approve: { from: ["proposed"], to: "approved" },
  reject:  { from: ["proposed"], to: "rejected" }
});

export function canTransition(status, action)      // boolean; unknown action -> false
export function initialStatus({ source, actor })   // "draft" only for actor.kind "human" and source "human"
export function applyTransition(item, { action, actor, rationale, at })
  // pure; returns a new object; does not bump version (the store does via expectedVersion)
  // throws SpecError: VALIDATION_FAILED (unknown action), HUMAN_APPROVAL_REQUIRED,
  //   INVALID_TRANSITION { id, status, action }, RATIONALE_REQUIRED
  // sets status, updatedAt, updatedBy; pushes history { action, actor, at, version: item.version + 1 };
  // approve/reject push review { reviewer: actor, verdict: action, comment: rationale, at, advisory: false }
export function toGraphReviewState(status, { verification } = {})
  // draft->"candidate", proposed->"proposed", approved->verification ?? "approved"
  //   (verification in "verified" | "stale" | "conflicted"), deprecated->"deprecated", rejected->"rejected"
  // unknown status -> TypeError
```

`applyTransition` checks only what it can see on the item. The evidence check needs other files, so the service does it.

### `src/agent-permissions.js`

```js
export const PERMISSIONS = Object.freeze(["read", "propose", "review"]);
export const DEFAULT_AGENT_PERMISSIONS = Object.freeze(["read", "propose"]);
export async function loadAgents(root)
  // reads <root>/.spec/agents.json with parseStoredJson + validateAgents (008 data model §8)
  // missing file -> { actors: [], defaultAgentPermissions: ["read", "propose"] }
  // invalid -> SpecError STORE_CORRUPT { path: ".spec/agents.json" }
export function actorKey(actor)                 // `${actor.kind}:${actor.id}`, the agents.json id
export function permissionsFor(actor, config)
  // array; agent found by actorKey with `permissions` -> that list; else defaultAgentPermissions
export function can(actor, permission, config)  // boolean; human and system -> true
export function requirePermission(actor, permission, config)
  // throws SpecError PERMISSION_DENIED { actor: actor.id, permission }
```

An agent not listed in `config.actors`, or listed without `permissions`, gets `config.defaultAgentPermissions`.

### `src/redaction.js`

```js
export const SECRET_LITERAL_PATTERN = /(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{35}|gh[pousr]_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|token\s*[:=]\s*["'][^"']+["'])/i;
export const REDACTED = "[REDACTED]";
export const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD/i;
export function redactSecrets(text, { env = process.env } = {})
```

`redactSecrets`:

1. Non-string input: return it unchanged.
2. Replace every match of `new RegExp(SECRET_LITERAL_PATTERN.source, "gi")` with `REDACTED`.
3. For each env var whose name matches `SECRET_ENV_NAME` and whose value is at least 8 characters, replace every literal occurrence of the value with `REDACTED` (use `split(value).join(REDACTED)`, not a regex).
4. Return the result.

The exported pattern keeps its original flags (`i`, no `g`) so `security-review.js` behaves the same. Never call `.test` on a `g` copy that is shared across calls.

### `src/path-guard.js`

```js
export async function resolveInsideRoot(root, input, { mustExist = false } = {})
  // returns { absolute, relative } where relative uses forward slashes
```

1. `input` not a non-empty string or contains `\0`: `VALIDATION_FAILED`, path `path`.
2. `absolute = resolve(root, input)`; `rel = relative(resolve(root), absolute)`. If `isAbsolute(rel)`, `rel === ".."`, or `rel.startsWith(".." + sep)`: `PATH_OUTSIDE_ROOT`, `details: { path: input }`.
3. `realpath` of root and of `absolute`. If `absolute` does not exist: `mustExist` → `NOT_FOUND`, `details: { path: input }`; otherwise check the realpath of the nearest existing parent.
4. Repeat the step 2 check on the real paths: `PATH_OUTSIDE_ROOT`.

Same logic as `repositoryPath` in `src/platform-http.js` lines 102–115, with `SpecError` instead of plain `Error`. That function is not changed here; spec 011 switches it.

### `src/spec-service.js`

See [contracts/service.md](contracts/service.md). Internal layout:

- `createSpecService(options)` returns a frozen object of methods.
- `mutate(method, args, options, work)` runs §2.2 of the contract: option check, lock, idempotency, `work(ctx)`, writes, audit, cache. `work` returns `{ result, files, audit }` where `files` is a list of `{ kind: "item" | "link" | "changeset" | "project", value, expectedVersion, action }` or `{ kind: "link", id, action: "delete" }`. Only `mutate` writes.
- `ctx` gives `now` (one `clock()` call per mutation, so every timestamp in one call matches), `actor`, `store`, `project`, `nextId(prefix)` (in-memory counter bump; the project file is written once).
- Helpers: `assertEvidence(ids)`, `assertEndpoints(link)`, `assertApiUnique(item)`, `pushHistory(item, entry)` (cap 50).

`dryRun` runs the same `work` with a store that refuses writes. `nextId` in a dry run returns the next value without saving it.

## Affected Files

- New: `src/lifecycle.js`, `src/agent-permissions.js`, `src/redaction.js`, `src/path-guard.js`, `src/spec-service.js`
- Changed: `src/security-review.js` (import `SECRET_LITERAL_PATTERN` from `./redaction.js`; delete the local literal; no other change)
- New tests: `test/lifecycle.test.js`, `test/spec-service.test.js`, `test/changesets.test.js`, `test/agent-permissions.test.js`, `test/redaction.test.js`, `test/path-guard.test.js`
- Uses fixture `test/fixtures/membership-app/` from spec 008 task T001 (copied to a temp directory per test; never changed in place)

## Test Plan

- Every test copies the fixture with `cp(fixture, tmp, { recursive: true })` into `mkdtemp(join(tmpdir(), "speccraft-"))` and removes it in `after`.
- Clock fixed at `2026-11-27T10:00:00.000Z`.
- Actors (service actor `id` has no kind prefix; `agents.json` keys them as `<kind>:<id>`): `HUMAN = { id: "dev@example.com", kind: "human" }`, `AGENT_A = { id: "agent-a", kind: "agent" }`, `AGENT_B = { id: "agent-b", kind: "agent" }`. Tests that need `review` write `.spec/agents.json` with `{ "actors": [{ "id": "agent:agent-b", "kind": "agent", "createdAt": "2026-11-27T10:00:00.000Z", "permissions": ["read", "propose", "review"] }], "defaultAgentPermissions": ["read", "propose"] }`.
- "Nothing written" is checked by hashing every file under `.spec/` (excluding `.cache/`) before and after.
- Test names are in [tasks.md](tasks.md).

## Risks

- The store lock is per process and file-based. Two processes (CLI and MCP server) on one store serialize through the lock file; a crashed holder leaves a stale lock that `doctor` reports.
- Search reads every item on each call. Fine for v1 sizes; spec 019's benchmark sets the bound.
