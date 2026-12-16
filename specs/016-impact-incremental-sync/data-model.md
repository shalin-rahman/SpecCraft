# Data Model: Impact analysis and incremental sync

**Spec**: [spec.md](spec.md) | **Date**: 2026-11-27

## Impact input

```js
service.impact({ id })            // start at one item or code: node
service.impact({ paths: ["src/membership.js"] })
service.impact({ changed: true }) // paths from the scan cache
```

Paths are repository-relative with `/` separators. Each is checked with `resolveInsideRoot` from `src/path-guard.js`, which spec 009 task T003 creates. A removed path is checked against the root's real path without `realpath` on the missing file.

## Traversal

```js
const { graph } = buildSpecGraph({
  items, links, codeGraph,
  includeStatuses: ["approved", "proposed"],
  includeLinkStatuses: ["approved", "proposed"],
});
traverseKnowledgeGraph(graph, start, { direction: "both", maxDepth: 4, maxNodes: 5000 });
```

With several start nodes, run once per start and merge. An entry keeps its shortest path; ties go to the path whose link IDs sort first.

Code-graph edges (`defines`, `imports`, `calls`, `tests`, `exposes`) are followed with the code graph included. Item-to-item and item-to-code edges come from LINK items.

On a `RangeError`, retry with depth 3, 2, 1 and set `truncatedDepth`.

## Impact report

```json
{
  "schemaVersion": 1,
  "source": { "kind": "paths", "paths": ["src/membership.js"], "computedFrom": "input" },
  "storeRevision": "sha256:…",
  "codeRevision": "sha256:…",
  "truncatedDepth": null,
  "changedCode": [
    { "path": "src/membership.js", "change": "changed", "symbols": ["code:src/membership.js#closeMembership", "code:src/membership.js#reopenMembership"] }
  ],
  "affected": [
    {
      "id": "REQ-0001", "kind": "item", "type": "requirement", "status": "approved",
      "linkStatus": "approved", "distance": 1, "severity": "direct",
      "path": [{ "from": "REQ-0001", "type": "implemented-in", "to": "code:src/membership.js#closeMembership", "link": "LINK-0004", "status": "approved" }],
      "reason": "implemented by changed code"
    },
    {
      "id": "WF-0001", "kind": "item", "type": "workflow", "status": "approved",
      "linkStatus": "approved", "distance": 2, "severity": "indirect",
      "path": [
        { "from": "REQ-0001", "type": "implemented-in", "to": "code:src/membership.js#closeMembership", "link": "LINK-0004", "status": "approved" },
        { "from": "REQ-0001", "type": "constrained-by", "to": "WF-0001", "link": "LINK-0002", "status": "approved" }
      ],
      "reason": "constrains REQ-0001"
    },
    {
      "id": "REQ-0003", "kind": "item", "type": "requirement", "status": "approved",
      "linkStatus": "proposed", "distance": 4, "severity": "indirect",
      "path": [
        { "from": "code:src/routes.js", "type": "imports", "to": "code:src/membership.js" },
        { "from": "code:src/routes.js", "type": "imports", "to": "code:src/transactions.js" },
        { "from": "code:src/transactions.js", "type": "defines", "to": "code:src/transactions.js#createTransaction" },
        { "from": "REQ-0003", "type": "contradicts", "to": "code:src/transactions.js#createTransaction", "link": "LINK-0006", "status": "proposed" }
      ],
      "reason": "contradiction candidate on code that shares an importer with the changed file"
    }
  ],
  "links": ["LINK-0001", "LINK-0002", "LINK-0003", "LINK-0004", "LINK-0005", "LINK-0006", "LINK-0007"],
  "tests": [
    { "id": "code:test/membership.test.js", "via": "imports", "distance": 1 },
    { "id": "code:test/membership.test.js#test:closes a membership with zero balance", "via": "defines", "distance": 2 }
  ],
  "changesets": [],
  "summary": { "items": 6, "direct": 1, "indirect": 5, "links": 7, "tests": 2, "changesets": 0, "proposedOnly": 2 },
  "message": "6 items affected (1 direct), 2 tests, 0 open changesets."
}
```

Field rules:

- `source.kind`: `id`, `paths` or `changed`. `computedFrom`: `input` or `scan-cache`. For `id`, `source.id` replaces `source.paths`.
- `changedCode[].change`: `added`, `changed` or `removed`, from `detectDrift`. Empty for `kind: "id"`.
- `affected` holds items only, not code nodes. `distance` counts edges from the nearest start node. Start items themselves are not listed.
- `severity`: `direct` at distance 1 from a start node, else `indirect`. When the start is a code node, distance 1 means an item linked straight to that code.
- `linkStatus`: `approved` when every link on the path is approved, else `proposed`. `summary.proposedOnly` counts entries with `proposed`.
- `links`: IDs of every approved or proposed LINK whose two endpoints were both reached (start nodes included), sorted. This covers every link on a reported path, plus links such as LINK-0004 that end at a code node.
- `tests`: test files (`isTestFile`), parser test nodes and `test-spec` items reached, sorted by ID. Start nodes are not listed. `via` is the LINK ID of the last step, or the code edge type when the last step is a code edge.
- Code-edge steps in `path` have no `link` or `status`.
- `changesets`: change sets with status `open` whose targets include an affected item or a start item, as `{ id, title, status, targets }` with only the matching targets. A change set's targets are its operations' `target` values plus the endpoints of `link` operations (spec 009 has no `targets` field and no `in-review` status).
- `message`: one plain sentence for CLI and MCP output.
- `source.status`: for an item `id`, the start item's status, so a report on a deprecated or rejected item says so.
- `reason`: `<type> link to changed code` for a direct entry from code, else the last step as `<from> <type> <to>`.
- Sort `affected` by distance, then ID. Written with `stableStringify`.

## Trace result

```json
{ "schemaVersion": 1, "id": "REQ-0001", "depth": 3, "truncatedDepth": null,
  "nodes": [{ "id": "RULE-0001", "type": "rule", "status": "approved", "distance": 1, "path": [{ "from": "REQ-0001", "type": "governed-by", "to": "RULE-0001", "link": "LINK-0001", "status": "approved" }] }] }
```

Same graph as impact. Code-graph edges are not followed in trace; code nodes appear only as link endpoints, with `type: "code"` and `status: null`, because trace does not parse code and cannot tell a file from a symbol.

## Scan cache: `.spec/.cache/scan.json`

```json
{
  "schemaVersion": 1,
  "parserVersion": "1",
  "settingsHash": "sha256:<hex of stableStringify(settings.scan)>",
  "revision": "sha256:…",
  "truncated": false,
  "files": {
    "src/membership.js": {
      "hash": "<sha256 hex, as scanRepository>",
      "language": "javascript",
      "size": 656,
      "mtimeMs": 1795000000000,
      "parsed": {
        "symbols": [{ "id": "src/membership.js#closeMembership", "name": "closeMembership", "kind": "function", "line": 8, "endLine": 11, "exported": true }],
        "imports": [], "exports": [{ "names": ["closeMembership"], "line": 8, "default": false }],
        "calls": [], "routes": [], "tests": [], "diagnostics": []
      },
      "rangeHashes": { "8-11": "sha256:…" }
    }
  }
}
```

- `parsed` holds exactly what `parserRegistry.parse(file)` returned (symbols already carry `exported`).
- `rangeHashes` maps `"<line>-<endLine>"` to the `sha256:` hash of those lines, for every symbol, route, test and guard range. `BabelEvidenceProvider` uses them for a reused file, which has no content (tasks.md A1).
- `parserVersion` is a constant in `src/scan-cache.js`. Bump it when parser output changes.
- No file content is stored.
- The file is written to a temp name and renamed, so a crash never leaves half a file.

## Incremental sync steps

1. Load the cache. If it is missing, unreadable, or `schemaVersion`, `parserVersion` or `settingsHash` differ, or `full` is true, use an empty cache.
2. Walk the tree with the scanner's ignore rules and extensions (with `paths`, walk only those paths and keep the other cache entries). `stat` each file.
3. Size and time match the cache: reuse the entry without reading the file.
4. Otherwise read the file and hash it. Same hash: update `size` and `mtimeMs`, keep `parsed`. New hash: mark it for parsing.
5. Build the scan object `{ root, files, revision, truncated }`, where reused files have no `content` but carry `rangeHashes`; compare reads such a file from disk only when it needs the text. The caching registry returns `parsed` from the cache for unchanged files and calls the real registry for the rest.
6. Run `buildCodeGraph(scan, { parserRegistry: cachingRegistry })`.
7. Changed paths for the report: `detectDrift({ scan: { files: previousEntries } }, { scan: { files: currentEntries } })`, where entries are `{ path, hash }`.
8. Run spec 014's compare, then write `scan.json` and `verification.json`.

`revision` is computed the same way `scanRepository` computes it today, over `path` and `hash` of every file, so a cached and a full scan of the same tree give the same revision.

## Caching registry (`src/scan-cache.js`)

```js
export const SCAN_CACHE_VERSION = 1;
export const PARSER_VERSION = "1";
export async function loadScanCache(specDir) // → cache | null
export async function saveScanCache(specDir, cache)
export async function incrementalScan(root, { cache, settings, paths, full, read }) // → { scan, entries, reparse: string[], drift, hadCache, toCache() }
export function createCachingRegistry(registry, entries) // → { parse(file) }
```

`createCachingRegistry(...).parse(file)` returns `entries[file.path].parsed` when present and the hash matches, else calls `registry.parse(file)`, which needs `file.content`.

## Labelled set: `benchmarks/labelled/change-impact.json`

The file uses the spec 019 labelled set format (019 data model, "Labelled set file"). One case:

```json
{
  "schemaVersion": 1,
  "problem": "change-impact",
  "description": "Items affected by a code change or an item change",
  "fixture": "test/fixtures/membership-app",
  "metric": "impact",
  "reviewStatus": "draft",
  "reviewedBy": null,
  "reviewedAt": null,
  "cases": [
    { "id": "imp-001",
      "input": { "paths": ["src/membership.js"] },
      "expected": ["src/membership.js=>API-0001", "src/membership.js=>REQ-0001", "src/membership.js=>REQ-0003", "src/membership.js=>REQ-0004", "src/membership.js=>RULE-0001", "src/membership.js=>WF-0001"],
      "notes": "REQ-0003 is 4 edges away through src/routes.js imports and LINK-0006" }
  ]
}
```

REQ-0003 is in the set: the changed file is a start node (spec FR-004), and `src/routes.js` imports both `src/membership.js` and `src/transactions.js`, so REQ-0003 is 4 edges away through LINK-0006.

The key is `<root>=><affected id>`, where `<root>` is the input `id`, or the input `paths` joined with `,`. Spec 019 computes recall and precision from these keys, summed over cases (019 data model, "Scoring rules"). At least 20 cases, mixing `id` and `paths` inputs, over two fixtures.
