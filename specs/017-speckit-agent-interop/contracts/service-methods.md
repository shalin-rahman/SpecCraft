# Service methods, CLI and HTTP for spec 017

All three are methods on the object returned by `createSpecService({ root, clock, actor })` in `src/spec-service.js`. The service delegates to `src/speckit-bridge.js` and `src/agent-files.js`. Mutations return `{ result, writes, auditRecord }` as in [product scope §6.6](../../../docs/product-scope.md), where the service layer is defined. Each method takes one object that holds its own fields and `dryRun` and `idempotencyKey`, which is how the spec 011 HTTP routes call it; any other field fails with `VALIDATION_FAILED`, rule `unknown`.

## exportSpeckit

```js
service.exportSpeckit({ out = "specs", ids, force = false, dryRun = false, idempotencyKey })
```

- `ids`: optional array of requirement IDs. Default: every approved requirement.
- `result`:

```json
{
  "entries": [
    { "id": "REQ-0001", "folder": "specs/020-close-membership-with-zero-balance", "path": "specs/020-close-membership-with-zero-balance/spec.md", "action": "created", "warnings": [] }
  ]
}
```

- `writes`: `[{ path, action, bytes }]` for `created` and `updated` entries only, `action` being `create` or `update`.
- `auditRecord`: one record with `operation: "export"`, `target: "*"` and `summary: "export <n> requirements to <out>"` (spec 008 data model §6, the audit record), or `null` if nothing was written. Open: `export` is added to the 008 operation list for this.
- Errors: `STORE_NOT_INITIALIZED`, `PATH_OUTSIDE_ROOT` (`out`), `NOT_FOUND` (`details.ids`), `VALIDATION_FAILED` (`details.fields: [{ field: "ids[1]", rule: "must-be-approved" }]`), `PERMISSION_DENIED`.

## importSpeckit

```js
service.importSpeckit({ from = "specs", dryRun = false, idempotencyKey })
```

- `result`:

```json
{
  "created": ["REQ-0005", "REQ-0006", "TEST-0002", "CLAR-0001", "EVD-0010"],
  "unchanged": ["specs/012-x/spec.md#FR-001"],
  "changesets": ["CS-0003"],
  "skipped": [ { "path": "specs/013-y/spec.md", "reason": "no-functional-requirements" } ]
}
```

- `reason` values: `no-functional-requirements`, `file-too-large`, `not-utf8` for files; `not-editable`, `duplicate` for lines.
- One audit record per import that writes anything: `operation: "import"`, `target: "*"`, `details: { created, changesets }` (FR-016, AC-10). (Analysis A4, 2026-12-18: this replaces "one audit record per item", which contradicted FR-016.)
- `skipped` also lists single lines, keyed `<path>#FR-NNN` or `<path>#USn`: `not-editable` when the item they map to is deprecated or rejected, `duplicate` when one run meets the same requirement twice with different text.
- Errors: `STORE_NOT_INITIALIZED`, `PATH_OUTSIDE_ROOT`, `PERMISSION_DENIED`.

## generateAgentFiles

```js
service.generateAgentFiles({ targets = ["agents", "claude"], dryRun = false, idempotencyKey })
```

- `targets`: `agents` writes `AGENTS.md`, `claude` writes `CLAUDE.md`, both at the repository root.
- `result`: `{ files: [ { target: "agents", path: "AGENTS.md", action: "created" | "updated" | "appended" | "unchanged" } ] }`.
- Errors: `VALIDATION_FAILED` with `rule: "unbalanced-markers"` or `rule: "duplicate-markers"` or `rule: "unknown-target"`; `PERMISSION_DENIED`.
- Needs an initialized store (decision D-32, product scope §11); without one it fails with `STORE_NOT_INITIALIZED`. The project name comes from `.spec/project.json` `name`, else the root folder name.
- `auditRecord`: one record with `operation: "export"`, `target: "*"`, `details: { files }`, or `null` when no file changed. (Analysis A3, 2026-12-18: the 008 operation list has no agent-files operation; generate writes repository files as export does.)

## CLI (spec 010 owns parsing; these are the 017 commands)

| Command | Service call | Exit |
| --- | --- | --- |
| `speccraft export --target speckit [--out specs] [--ids REQ-0001,REQ-0002] [--force]` | `exportSpeckit` | 0, or error exit from product scope §6.8 |
| `speccraft import --source speckit [--from specs]` | `importSpeckit` | 0 |
| `speccraft agents generate [--target agents\|claude]` | `generateAgentFiles` | 0 |

`--target` values other than `speckit` for export, and `--source` other than `speckit` for import, fail with `VALIDATION_FAILED` (exit 2). Human output prints one line per entry: `created  specs/020-…/spec.md  REQ-0001`. `--json` prints the `result` object.

## HTTP (spec 011 owns the router; these are the 017 routes)

| Route | Body | Response |
| --- | --- | --- |
| `POST /api/export/speckit` | `{ out, ids, force, dryRun }` | 200 `{ result, writes, auditRecord }` |
| `POST /api/import/speckit` | `{ from, dryRun }` | 200 same shape |
| `POST /api/agents/generate` | `{ targets, dryRun }` | 200 same shape |

These three are not MCP tools in v1 (spec 011 MCP tools contract, the list of service methods kept off MCP). Agents use the CLI or HTTP for them.

## Module exports

`src/speckit-bridge.js`:

```js
export function renderSpeckitSpec(item, related, { folder })  // → string (body plus marker)
export function parseSpeckitSpec(text, { path })              // → { title, marker, frs, stories, clarifications }
export function slugify(title)                                 // → string
export function nextFolderNumber(existingFolderNames)          // → "020"
export function readExportMarker(text)                         // → { id, version, hash } | null
```

`parseSpeckitSpec` result:

```json
{
  "title": "Close membership",
  "marker": { "id": "REQ-0001", "version": 3, "hash": "sha256:…" },
  "frs": [ { "key": "FR-001", "statement": "…", "refId": null, "startLine": 30, "endLine": 30, "clarifications": ["retention period"] } ],
  "stories": [ { "n": 1, "title": "…", "priority": "high", "startLine": 8, "endLine": 20, "scenarios": [ { "id": "AC-1-1", "given": "…", "when": "…", "then": "…", "line": 14 } ] } ]
}
```

`src/agent-files.js`:

```js
export const SPECCRAFT_BEGIN = "<!-- speccraft:begin -->";
export const SPECCRAFT_END = "<!-- speccraft:end -->";
export function renderAgentSection(target, { projectName, toolNames })  // → string including markers, "\n" endings
export function mergeAgentSection(existingText, section)                 // → { text, action } or throws SpecError
```
