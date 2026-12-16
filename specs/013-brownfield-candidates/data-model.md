# Data model: brownfield candidates

All shapes of stored items come from the [008 data model](../008-spec-store/data-model.md). This file adds the code-fact shapes, the mapping rules and the result shape.

## 1. Parser changes (`src/parser-adapter.js`, `src/code-graph.js`)

All are additive. Existing fields and IDs do not change.

| Change | Rule |
| --- | --- |
| Symbol `endLine` (JS/TS) | `addSymbol` records `endLine: node.loc?.end.line ?? line` |
| Symbol `endLine` (Python) | the line before the next non-blank, non-comment line whose indent is the same or lower (a `def`, `class`, decorator or statement), else the last line of the file; trailing blank lines are not counted |
| Test `endLine` (JS/TS) | `result.tests` entries record `endLine: node.loc?.end.line ?? line` (the whole `test(...)` call) |
| Test `endLine` (Python) | copied from the symbol |
| Route table | in a JS/TS file, an `ObjectExpression` with a `method` property that is a string literal in `GET POST PUT PATCH DELETE HEAD OPTIONS` (any case) and a `path` property that is a string literal starting with `/` is a route. Push `{ id: "<file>#<METHOD> <path>", method, path, file, line, endLine, handler, evidence }`. `handler` is the name when the `handler` property is an `Identifier`, else `null`. Same `id` format as call routes |
| Call routes | add `endLine: node.loc?.end.line ?? line` and `handler: null` |
| `isTestFile` | export the existing function from `src/code-graph.js` unchanged |

A route found both as a call and as a table entry on the same line is pushed once.

## 2. `src/evidence-provider.js`

```js
export class CodeEvidenceProvider {        // the port (decision D-06)
  async scan({ paths = [] } = {}) { throw new Error("not implemented"); }
}

export class BabelEvidenceProvider extends CodeEvidenceProvider {
  constructor({ root, parserRegistry = createDefaultParserRegistry(), scanImpl = scanRepository })
  async scan({ paths = [] } = {}) -> CodeFacts
}
```

`CodeFacts`:

```js
{
  scan,            // the scanRepository result, unfiltered (spec 014 and 016 use it)
  codeGraph,       // buildCodeGraph(scan, { parserRegistry }), unfiltered
  symbols: [{ id, name, kind, file, line, endLine, exported, isTest, language }],
  routes:  [{ id, method, path, file, line, endLine, handler, isTest }],
  tests:   [{ id, name, file, line, endLine }],
  diagnostics: [...]  // all parser diagnostics, unfiltered
}
```

Rules:

- `paths` are repository-relative, already checked by the caller. A file is in scope when `paths` is empty, or its path equals an entry, or starts with an entry followed by `/`. Only `symbols`, `routes` and `tests` are filtered.
- Each file is parsed once with `parserRegistry.parse(file)`. `buildCodeGraph` gets the same registry.
- `exported` (JS/TS): true when the symbol name is in any `exports[].names`, or is the default export, or is the local name in `export { local as name }` (not a re-export with `from`), or the symbol is a method whose class is exported (method `id` is `<file>#<Class>.<method>`, so the class name is the part before the first `.`). The parser sets this flag.
- `exported` (Python): true when the name does not start with `_` and the symbol is top-level (not a method).
- `isTest` = `isTestFile(file.path)`.
- Order: by `file`, then `line`, then `id`.

## 3. `reverse` input

```js
reverse({ paths = [], kinds = ["route", "function", "test"] } = {}, options)
```

| Input | Rule | Error |
| --- | --- | --- |
| `paths` | array, max 100; each a string checked with `resolveInsideRoot(root, p, { mustExist: true })`; stored as the normalised relative path | `VALIDATION_FAILED` path `paths`; `PATH_OUTSIDE_ROOT`; `NOT_FOUND` |
| `kinds` | array, 1–3 entries, each `route`, `function` or `test`, unique | `VALIDATION_FAILED`, rule `min`, `enum` or `unique`, path `kinds` or `kinds[i]` |
| `options` | 009 contract §2.1 (`dryRun`, `idempotencyKey`) | as 009 |

## 4. Code fact to candidate draft

Process kinds in the order route, function, test, and facts in `CodeFacts` order. IDs come from `ctx.nextId` in that order.

### 4.1 Route → `api`

Applies to every route with `isTest: false`.

| Field | Value |
| --- | --- |
| `type` | `api` |
| `method` | route method, upper case |
| `path` | normalised: each segment `:name` becomes `{name}`; a trailing `/` is removed unless the path is `/` |
| `title` | `<METHOD> <normalised path>` |
| `statement` | `The system exposes <METHOD> <normalised path>, handled by <handler> in <file>.` When `handler` is `null`: `The system exposes <METHOD> <normalised path>, defined in <file>.` |
| `confidence` | §5 |
| `tags` | `["reverse"]` |
| evidence | `ctx.captureEvidence({ kind: "code", path: file, startLine: line, endLine, symbol: "<METHOD> <raw path>" })` |
| link | `{ from: <API id>, to: "code:<file>", type: "defined-in" }` |
| key | `api\|<file>#<METHOD> <raw path>` |

### 4.2 Exported function → `requirement`

Applies to symbols with `exported: true`, `isTest: false` and `kind` `function` or `method`. Classes are skipped (their methods are enough).

| Field | Value |
| --- | --- |
| `type` | `requirement` |
| `kind` | `functional` |
| `priority` | `medium` |
| `title` | `humanize(name)`; for a method, `humanize(method name)` |
| `statement` | `Candidate from code: <name> in <file>. Confirm what it should do before approval.` |
| `confidence` | §5 |
| `tags` | `["reverse"]` |
| evidence | `ctx.captureEvidence({ kind: "code", path: file, startLine: line, endLine, symbol: name })` |
| link | `{ from: <REQ id>, to: "code:<file>#<name>", type: "implemented-in" }` |
| key | `requirement\|<file>#<name>` |

`humanize(name)`: split on `_`, `-`, and before each upper-case letter that follows a lower-case letter or digit; drop empty parts; lower-case all; upper-case the first letter of the first word; join with one space; cut to 200. `closeMembership` → `Close membership`; `get_user_by_id` → `Get user by id`; `HTTPServer` → `Httpserver` (acceptable).

`<name>` in the link must match `CODE_REF_PATTERN` (`^code:[^\s#]+(#[A-Za-z0-9_$.<>-]+)?$`). A name that does not match is skipped with reason `unsupported-name`.

### 4.3 Test → `test-spec`

Applies to every entry in `tests` (JS/TS `test`, `it` and `describe` calls with a string title; Python `test_` functions in test files). A `describe` block whose range contains another test in the same file is skipped with reason `container`.

| Field | Value |
| --- | --- |
| `type` | `test-spec` |
| `level` | `e2e` when the path has a segment `e2e` or a name part `.e2e.`; `integration` when it has a segment `integration` or a name part `.int.` or `.integration.`; else `unit` |
| `title` | test name, cut to 200 |
| `statement` | `Candidate from test: "<title>" in <file>.` |
| `scenarios` | one entry, §4.4 |
| `codeRefs` | `["code:<file>"]` |
| `confidence` | §5 |
| `tags` | `["reverse"]` |
| evidence | `ctx.captureEvidence({ kind: "test", path: file, startLine: line, endLine, symbol: name })` |
| link | none |
| key | `test-spec\|<file>#<name>` (full name, not cut) |

### 4.4 Scenario from comments

Read lines `line..endLine` of the file. For each of `given`, `when`, `then`, take the first line that matches `^\s*(?://|#)\s*(given|when|then)\b[\s:,-]*(.+)$` (case-insensitive) for that word, and use group 2 trimmed, cut to 1000.

- All three found: `{ id: "SC-1", given, when, then }`.
- Otherwise fill the missing ones: given `Not stated in the test`, when `<title>`, then `The test assertions pass`.

The fixture test gives given `an active member with zero balance`, when `the member is closed`, then `the state is CLOSED`.

## 5. Confidence

| Fact | JS/TS | Python |
| --- | --- | --- |
| route | 0.5 | not detected in v1 |
| exported function or method | 0.4 | 0.3 |
| test | 0.5 | 0.4 |

All are below 0.6, the confidence of imported items (spec 017 plan decision 4), and below the 0.8 cap in 008 data model §2. Links take the same confidence as their item.

## 6. Skip rules

Check in this order. The first match decides. `by` lists the IDs found, sorted.

| Order | Reason | Route | Function | Test |
| --- | --- | --- | --- | --- |
| 1 | `duplicate-in-run` | an earlier route in this run has the same method and normalised path | an earlier symbol in this run has the same key | an earlier test has the same key |
| 2 | `rejected-before` | a `rejected` API item with source `reverse-engineered` and the same method and normalised path | a `rejected` requirement with source `reverse-engineered` that is the `from` of any link to `code:<file>#<name>` | a `rejected` test-spec with source `reverse-engineered`, the same `title` and `codeRefs` containing `code:<file>` |
| 3 | `exists` | a non-rejected API item with source `reverse-engineered` and the same method and normalised path | a non-rejected requirement with source `reverse-engineered` that is the `from` of a non-rejected link to `code:<file>#<name>` | a non-rejected test-spec with source `reverse-engineered`, the same title and the file in `codeRefs` |
| 4 | `covered` | any other non-rejected API item with the same method and normalised path (compare after normalising both) | first, non-rejected links whose `from` or `to` is `code:<file>#<name>` (for a method, also `code:<file>#<Class>`), `by` = those link IDs; only if there are none, non-rejected items that list in `evidence` a non-rejected evidence item with `locator.path` = file and `locator.symbol` = name, `by` = those item IDs | any non-rejected test-spec whose `codeRefs` contains `code:<file>` and whose title equals the test title |
| 5 | `unsupported-name` | none | name fails `CODE_REF_PATTERN` | none |

A test whose line range holds another test in the same file is skipped with reason `container` before the checks above (§4.3).

`unsupported-name` also applies where the item or link would fail its schema: a route whose method is not an API method (`app.all(...)` gives `ALL`) or whose normalised path has whitespace, a test with a blank title, and any fact whose `code:<file>` ref fails `CODE_REF_PATTERN` (a path with a space). `by` is empty for `container`, `duplicate-in-run` and `unsupported-name`.

A skip creates nothing and captures no evidence.

## 7. Result

```js
{
  candidates: [{ id, type, key, confidence, linkId }],   // linkId null for test-spec
  evidence:   [{ id, deduplicated }],                     // every evidence ID referenced, in first-use order
  links:      [ids],
  skipped:    [{ kind, key, reason, by }]                 // kind: "route" | "function" | "test"
}
```

`writes` (009 contract §2.1) in this order: `.spec/project.json` (counter bump, once), then for each candidate in order: its new evidence file (if not deduplicated), its item file, its link file.

New links: `status: "proposed"`, `source: "reverse-engineered"`, `confidence` as the item, `evidence: [<the candidate's evidence ID>]`, `rationale: "Reverse-engineered from <file>:<line>"`, created by the system actor.

## 8. Audit

One record when the run writes, none otherwise:

- `operation`: `reverse.run`
- `actor`: the service actor (who ran it)
- `target`: `"*"`
- `summary`: `reverse: <c> created, <s> skipped` (string, 1–300 characters)
- `details`: `{ created: [candidate IDs], evidence: [new evidence IDs], links: [link IDs] }`
- `idempotencyKey`: from options, or `null`

## 9. Errors

| Code | When |
| --- | --- |
| `VALIDATION_FAILED` | bad `paths`, `kinds` or options |
| `PATH_OUTSIDE_ROOT` | a `paths` entry leaves the root |
| `NOT_FOUND` | a `paths` entry does not exist |
| `PERMISSION_DENIED` | agent without `propose` |
| `IDEMPOTENCY_MISMATCH` | 009 contract §2.2 step 4 |
| lock errors | 009 contract (store lock) |

Parse failures are not errors. They stay in the provider's `diagnostics` and the file gives no facts.
