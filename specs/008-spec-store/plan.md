# Implementation Plan: `.spec/` store

**Branch**: `008-spec-store` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md) | **Data model**: [data-model.md](data-model.md)
**Status**: Implemented, 2026-12-16

## Summary

Add four new modules: error codes, stable JSON, schema validation, and a file store for `.spec/`. Reuse the existing atomic write, file lock and hash-chained audit log. The one change to an existing module is a new optional `lockPath` option on `FileJobQueue` (see decision 2).

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+ (D-25)
**Dependencies**: Node built-ins only (`node:fs/promises`, `node:path`, `node:crypto`)
**Reused code**: `persistAtomically` and `FileJobQueue#withLock` from `src/file-job-queue.js`; `DurableAuditLog` from `src/file-stores.js`; `KNOWLEDGE_RELATIONSHIP_TYPES` from `src/knowledge-graph.js`
**Tests**: `node --test`, new files `test/spec-errors.test.js`, `test/stable-json.test.js`, `test/spec-schema.test.js`, `test/spec-store.test.js`
**Verification**: `npm test`, `git diff --check`

## Decisions

1. **Store methods do not take the lock themselves.** `FileJobQueue#withLock` is not reentrant. The service (spec 009) wraps each whole mutation in `store.withLock(fn)` so `nextId`, `writeItem` and `appendAudit` run as one unit. Read methods never lock. Tests call `withLock` directly.
2. **Lock file is `.spec/.lock`** (product scope §6.1, store layout). `FileJobQueue` gets a new optional constructor option `lockPath`; the default stays `${filePath}.lock`, so existing callers do not change. The store passes `lockPath: join(specDir, ".lock")`. `DurableAuditLog` still locks `.spec/audit.jsonl.lock`. `init` adds both lock files to `.gitignore`. Decided by the owner on 2026-11-27.
3. **Audit `createdAt` uses the wall clock.** `DurableAuditLog` sets it internally. Tests do not compare audit bytes; they check fields and `verifyAudit`. Item timestamps use the injected `clock`.
4. **`DurableAuditLog#verify` returns a boolean.** `verifyAudit` re-walks the chain itself to report `brokenAt`, using the same digest (`sha256` of `JSON.stringify(recordWithoutHash)`, insertion order as written). Do not reorder keys before hashing: existing records were hashed in insertion order.
5. **Validation is hand-written**, no JSON Schema library. One function per type in `spec-schema.js`, sharing small helpers (`requireString`, `requireEnum`, `optionalArray`).
6. **The store does not check cross-file references** (evidence IDs exist, link endpoints exist, API uniqueness). The service does, because it already reads related files.
7. **Existing modules stay untouched.** `createSpecProject`, `createRequirement` and the rest of `src/spec-model.js` keep working for the current HTTP server and tests until spec 011 switches the server to the service layer.

## Module contracts

### `src/spec-errors.js`

```js
export const ERROR_CODES = Object.freeze({
  VALIDATION_FAILED: { http: 400, exit: 2 },
  PATH_OUTSIDE_ROOT: { http: 400, exit: 2 },
  AUTH_REQUIRED: { http: 401, exit: 1 },
  PERMISSION_DENIED: { http: 403, exit: 5 },
  HUMAN_APPROVAL_REQUIRED: { http: 403, exit: 5 },
  SELF_REVIEW_FORBIDDEN: { http: 403, exit: 5 },
  NOT_FOUND: { http: 404, exit: 3 },
  VERSION_CONFLICT: { http: 409, exit: 4 },
  INVALID_TRANSITION: { http: 409, exit: 4 },
  IDEMPOTENCY_MISMATCH: { http: 409, exit: 4 },
  STORE_NOT_INITIALIZED: { http: 409, exit: 6 },
  PAYLOAD_TOO_LARGE: { http: 413, exit: 2 },
  EVIDENCE_REQUIRED: { http: 422, exit: 2 },
  RATIONALE_REQUIRED: { http: 422, exit: 2 },
  BUDGET_TOO_SMALL: { http: 422, exit: 2 },
  RATE_LIMITED: { http: 429, exit: 1 },
  STORE_CORRUPT: { http: 500, exit: 7 },
  PROVIDER_UNAVAILABLE: { http: 503, exit: 8 },
  INTERNAL: { http: 500, exit: 1 }
});
export const FINDINGS_EXIT_CODE = 10;

export class SpecError extends Error {
  constructor(code, message, details = {})   // unknown code -> throws TypeError
  // fields: name = "SpecError", code, details, httpStatus, exitCode
  toJSON()                                   // { code, message, details }
}
export function isSpecError(value)
export function toErrorEnvelope(error)       // SpecError -> { error: { code, message, details } }
                                             // anything else -> { error: { code: "INTERNAL", message: "Internal error", details: {} } }
```

`toErrorEnvelope` never includes `error.stack` or the original message of a non-`SpecError`.

### `src/stable-json.js`

```js
export function stableStringify(value)   // string ending in "\n"
export function parseStoredJson(text, relativePath)  // strips BOM, accepts CRLF; bad JSON -> SpecError STORE_CORRUPT { path, reason }
```

`stableStringify` sorts object keys with the default string comparison (code point order), keeps array order, drops `undefined` object values like `JSON.stringify`, and throws `TypeError` for `NaN`, `Infinity`, `BigInt`, functions and cycles.

### `src/spec-schema.js`

See [data-model.md](data-model.md) §1.

### `src/spec-store.js`

```js
export function createSpecStore({ root, clock = () => new Date() })
```

Returns an object with these methods. `root` must be an absolute path; otherwise `TypeError`. `rel(path)` below means the repository-relative path with forward slashes.

| Method | Behavior | Errors |
| --- | --- | --- |
| `paths` | `{ root, specDir, projectFile, itemsDir, linksDir, changesetsDir, auditFile, cacheDir, lockFile }` (property, not method) | |
| `async isInitialized()` | `true` when `project.json` exists | |
| `async init({ name })` | FR-001. Returns `{ created: boolean, project, writes: [rel paths] }` | `VALIDATION_FAILED` for a bad name |
| `async readProject()` | Parse and `validateProject` | `STORE_NOT_INITIALIZED`, `STORE_CORRUPT` |
| `async writeProject(project)` | Validate, atomic write | `VALIDATION_FAILED` |
| `async nextId(prefix)` | Read project, `counters[prefix] += 1`, write project, return `formatId` | `VALIDATION_FAILED` for unknown prefix |
| `async readItem(id)` | Check `id` against `ID_PATTERN` before building any path (`VALIDATION_FAILED` otherwise), then read `items/<type>/<id>.json`, check `id` and folder match, `validateItem` | `NOT_FOUND`, `STORE_CORRUPT`, `STORE_NOT_INITIALIZED` |
| `async listItems({ type, status, source, tag } = {})` | Read all (or one type folder); filter; sort (FR-011) | `STORE_CORRUPT` |
| `async writeItem({ item, expectedVersion })` | FR-005. Sets `version`. Returns the written item | `VALIDATION_FAILED`, `VERSION_CONFLICT` |
| `async readLink(id)`, `async listLinks({ from, to, type, status } = {})` | As items (including the `ID_PATTERN` check), folder `links/` | `NOT_FOUND`, `STORE_CORRUPT` |
| `async writeLink({ link, expectedVersion })` | As `writeItem` with `validateLink` | as `writeItem` |
| `async removeLink(id)` | Deletes the file; returns the removed link | `NOT_FOUND` |
| `async readChangeset(id)`, `async listChangesets({ status } = {})` | `ID_PATTERN` check, then folder `changesets/` | `NOT_FOUND`, `STORE_CORRUPT` |
| `async writeChangeset({ changeset, expectedVersion })` | As `writeItem` with `validateChangeset` | as `writeItem` |
| `async appendAudit(entry)` | `DurableAuditLog#append`; returns the stored record | `STORE_NOT_INITIALIZED` |
| `async readAudit({ since, target, limit } = {})` | `since` is a sequence number (exclusive); `limit` default 100, max 1000; returns ascending | `STORE_CORRUPT` on bad line |
| `async verifyAudit()` | FR-009 | |
| `async readCache(name)`, `async writeCache(name, value)` | JSON files in `.cache/`; `name` matches `^[a-z0-9-]+\.json$`; missing file → `null` | `VALIDATION_FAILED` for bad name |
| `async revision()` | Store revision as defined in data model §9.1 (store revision). Used by specs 014, 015 and 016 as `storeRevision` | `STORE_NOT_INITIALIZED`, `STORE_CORRUPT` |
| `async withLock(fn)` | `FileJobQueue#withLock` with `lockPath` `.spec/.lock` | lock timeout error mapped to `INTERNAL` with `details.reason: "lock timeout"` |

`listItems` with `type` not in `ITEM_TYPES` throws `VALIDATION_FAILED`.

## Affected Files

- New: `src/spec-errors.js`, `src/stable-json.js`, `src/spec-schema.js`, `src/spec-store.js`
- New tests: `test/spec-errors.test.js`, `test/stable-json.test.js`, `test/spec-schema.test.js`, `test/spec-store.test.js`
- New fixture: `test/fixtures/membership-app/` (task T001)
- One change to an existing file: the optional `lockPath` option in `src/file-job-queue.js` (decision 2)

## Test Plan

Each test uses a fresh directory from `mkdtemp(join(tmpdir(), "speccraft-"))`, removed in `after`. The clock is fixed: `() => new Date("2026-11-27T10:00:00.000Z")`. Test names are listed in [tasks.md](tasks.md).

## Risks

- Windows antivirus can hold a file during `rename`. `persistAtomically` already uses temp-then-rename; if tests flake on Windows CI, add a retry on `EPERM` inside the store (max 3, 50 ms apart), not in `persistAtomically`.
- `DurableAuditLog#append` reads the whole log on each append (O(n)). Fine for v1 sizes (tens of thousands of records). Spec 019's benchmark watches it.
