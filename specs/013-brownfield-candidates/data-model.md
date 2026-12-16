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
| Guards (JS/TS, A1) | see below |

A route found both as a call and as a table entry on the same line is pushed once.

### 1.1 Guards (amendment A1)

A guard is an `IfStatement` with no `alternate` whose `consequent` is a `ThrowStatement`, or a `BlockStatement` whose only statement is a `ThrowStatement`. It is recorded only when the visitor's current enclosing symbol (the `currentSymbol` the visitor already tracks) is a `function` or `method`. Guards at module level, or with no named enclosing symbol, are not recorded. A guard nested inside another guard's block cannot occur (the block holds only a `throw`).

Push to `result.guards`:

| Field | Value |
| --- | --- |
| `id` | `<file>#<symbol>@<line>` |
| `symbol` | the enclosing symbol's name as used in its `id` (`name`, or `Class.method` for a method) |
| `file`, `line`, `endLine` | the `IfStatement`'s location (`node.loc.start.line`, `node.loc?.end.line ?? line`) |
| `condition` | the source text of `node.test` (`source.slice(test.start, test.end)`), raw |
| `errorName` | for `throw new X(...)` or `throw X(...)` with `X` an `Identifier`: `X`; else `null` |
| `message` | the first argument when it is a string literal or a template literal with no expressions; else `null` |

Python files record no guards in v1.

The parser stores raw text. Redaction happens in `src/reverse-engineer.js` (§4.5), so spec 014 can still read the unredacted condition locally.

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
  symbols: [{ id, name, kind, file, line, endLine, exported, isTest, language, contentHash }],
  routes:  [{ id, method, path, file, line, endLine, handler, isTest, contentHash }],
  tests:   [{ id, name, file, line, endLine, contentHash }],
  guards:  [{ id, symbol, file, line, endLine, condition, errorName, message, exported, isTest, contentHash }],  // A1
  diagnostics: [...]  // all parser diagnostics, unfiltered
}
```

Rules:

- `contentHash` (A1) on every fact: computed exactly as `ctx.captureEvidence` does (009 contract §8, steps 3–5): the file read as UTF-8 with `\r\n` replaced by `\n`, lines `line..endLine` joined with `\n`, then `"sha256:" + hex`. The provider reads each file once and reuses that text. The hashes must equal what `captureEvidence` would store for the same lines; a shared helper does both.
- Guard `exported` is the enclosing symbol's `exported` flag (a method follows its class). Guard `isTest` = `isTestFile(file.path)`.
- `paths` are repository-relative, already checked by the caller. A file is in scope when `paths` is empty, or its path equals an entry, or starts with an entry followed by `/`. Only `symbols`, `routes`, `tests` and `guards` are filtered.
- Each file is parsed once with `parserRegistry.parse(file)`. `buildCodeGraph` gets the same registry.
- `exported` (JS/TS): true when the symbol name is in any `exports[].names`, or is the default export, or is the local name in `export { local as name }` (not a re-export with `from`), or the symbol is a method whose class is exported (method `id` is `<file>#<Class>.<method>`, so the class name is the part before the first `.`). The parser sets this flag.
- `exported` (Python): true when the name does not start with `_` and the symbol is top-level (not a method).
- `isTest` = `isTestFile(file.path)`.
- Order: by `file`, then `line`, then `id`.

## 3. `reverse` input

```js
reverse({ paths = [], kinds = ["route", "function", "test", "guard"] } = {}, options)
```

| Input | Rule | Error |
| --- | --- | --- |
| `paths` | array, max 100; each a string checked with `resolveInsideRoot(root, p, { mustExist: true })`; stored as the normalised relative path | `VALIDATION_FAILED` path `paths`; `PATH_OUTSIDE_ROOT`; `NOT_FOUND` |
| `kinds` | array, 1–4 entries, each `route`, `function`, `test` or `guard` (A1), unique | `VALIDATION_FAILED`, rule `min`, `enum` or `unique`, path `kinds` or `kinds[i]` |
| `options` | 009 contract §2.1 (`dryRun`, `idempotencyKey`) | as 009 |

## 4. Code fact to candidate draft

Process kinds in the order route, function, test, guard, and facts in `CodeFacts` order. IDs come from `ctx.nextId` in that order. Guard comes last so the IDs of the first three kinds do not change for a store that has no rule candidates.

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

### 4.5 Guard → `rule` (A1)

Applies to guards with `exported: true` and `isTest: false`.

`guardText(s)` = `redactSecrets(s)`, then every run of whitespace (newlines included) replaced by one space, then trimmed. `<cond>` = `guardText(condition)` cut to 1000. `<msg>` = `guardText(message)` cut to 200, or `null` when `message` is `null` or `guardText` gives an empty string.

| Field | Value |
| --- | --- |
| `type` | `rule` |
| `ruleKind` | `validation` |
| `title` | `<msg>`; when `null`, `Guard in <humanize(symbol)>` (for a method, the method name), cut to 200 |
| `statement` | `Candidate from code: <symbol> in <file> rejects the call when <cond>. State the business rule this guard enforces before approval.` cut to 4000 |
| `condition` | `<cond>` |
| `consequence` | `<symbol> throws <errorName>: <msg>`; without `<msg>`, `<symbol> throws <errorName>`; without `errorName`, `<symbol> throws an error` (with `: <msg>` when present) |
| `exceptions` | `[]` |
| `confidence` | §5 |
| `tags` | `["reverse"]` |
| evidence | `ctx.captureEvidence({ kind: "code", path: file, startLine: line, endLine, symbol })` |
| link | `{ from: <RULE id>, to: "code:<file>#<symbol>", type: "implemented-in" }` |
| key | `rule\|<file>#<symbol> if <cond>` |

`<cond>` is redacted before it is used anywhere, so the key, the skipped list and the CLI output never hold a secret. Matching against stored rules (§6) compares stored `condition` with `<cond>`.

Fixture (`src/membership.js`, `src/transactions.js`):

| Guard | Outcome |
| --- | --- |
| `requestClosure`, line 4, `member.state !== "ACTIVE"` | candidate, title `Only active members can request closure`, consequence `requestClosure throws Error: Only active members can request closure` |
| `closeMembership`, line 9, `member.balance !== 0` | `covered`, `by: ["RULE-0001"]` (§6, rule 4) |
| `reopenMembership`, line 14, `member.state !== "CLOSED"` | candidate |
| `createTransaction`, line 4, `!ALLOWED_STATES.includes(member.state)` | candidate |
| `createTransaction`, line 5, `amount <= 0` | candidate |

## 5. Confidence

| Fact | JS/TS | Python |
| --- | --- | --- |
| route | 0.5 | not detected in v1 |
| exported function or method | 0.4 | 0.3 |
| test | 0.5 | 0.4 |
| guard (A1) | 0.3 | not detected in v1 |

All are below 0.6, the confidence of imported items (spec 017 plan decision 4), and below the 0.8 cap in 008 data model §2. Links take the same confidence as their item.

## 6. Skip rules

Check in this order. The first match decides. `by` lists the IDs found, sorted.

| Order | Reason | Route | Function | Test | Guard (A1) |
| --- | --- | --- | --- | --- | --- |
| 1 | `duplicate-in-run` | an earlier route in this run has the same method and normalised path | an earlier symbol in this run has the same key | an earlier test has the same key | an earlier guard has the same key |
| 2 | `rejected-before` | a `rejected` API item with source `reverse-engineered` and the same method and normalised path, still blocking (§6.1) | a `rejected` requirement with source `reverse-engineered` that is the `from` of any link to `code:<file>#<name>`, still blocking | a `rejected` test-spec with source `reverse-engineered`, the same `title` and `codeRefs` containing `code:<file>`, still blocking | a `rejected` rule with source `reverse-engineered`, `condition` equal to `<cond>`, that is the `from` of any link to `code:<file>#<symbol>`, still blocking |
| 3 | `exists` | a non-rejected API item with source `reverse-engineered` and the same method and normalised path | a non-rejected requirement with source `reverse-engineered` that is the `from` of a non-rejected link to `code:<file>#<name>` | a non-rejected test-spec with source `reverse-engineered`, the same title and the file in `codeRefs` | a non-rejected rule with source `reverse-engineered`, `condition` equal to `<cond>`, that is the `from` of a non-rejected link to `code:<file>#<symbol>` |
| 4 | `covered` | any other non-rejected API item with the same method and normalised path (compare after normalising both) | first, non-rejected links whose `from` or `to` is `code:<file>#<name>` (for a method, also `code:<file>#<Class>`), `by` = those link IDs; only if there are none, non-rejected items that list in `evidence` a non-rejected evidence item with `locator.path` = file and `locator.symbol` = name, `by` = those item IDs | any non-rejected test-spec whose `codeRefs` contains `code:<file>` and whose title equals the test title | non-rejected rules with a source other than `reverse-engineered` that are (a) at either end of a non-rejected link whose other end is `code:<file>#<symbol>` (for a method, also `code:<file>#<Class>`), or (b) the `to` of a non-rejected `governed-by` or `constrained-by` link whose `from` is a non-rejected requirement that is the `from` of a non-rejected `implemented-in` link to that code ref. `by` = those rule IDs |
| 5 | `unsupported-name` | none | name fails `CODE_REF_PATTERN` | none | `symbol` fails `CODE_REF_PATTERN`, or `<cond>` is empty |

For the function column's rule 4, two kinds of record are ignored: links and items that belong to a `rejected` candidate with source `reverse-engineered` (rejecting an item leaves its links as they were, and §6.1 could otherwise never propose the function again), and links to and citations by `rule` items with source `reverse-engineered` (a guard candidate does not say what its function should do).

A test whose line range holds another test in the same file is skipped with reason `container` before the checks above (§4.3).

`unsupported-name` also applies where the item or link would fail its schema: a route whose method is not an API method (`app.all(...)` gives `ALL`) or whose normalised path has whitespace, a test with a blank title, and any fact whose `code:<file>` ref fails `CODE_REF_PATTERN` (a path with a space). `by` is empty for `container`, `duplicate-in-run` and `unsupported-name`.

A skip creates nothing and captures no evidence.

### 6.1 Rejections and changed code (A1)

Rule 2 first collects the rejected items that match the fact (the "matching rejected items"). Each one is checked for whether it still blocks:

- Its comparable evidence is every evidence item it lists with `kind` `code` or `test` and a `locator.path`, whatever that evidence item's own status.
- It blocks when some comparable evidence item has `locator.path` equal to the fact's file and `contentHash` equal to the fact's `contentHash`. That means the code is unchanged.
- It also blocks when it has no comparable evidence at all. With nothing to compare, the rejection holds.
- Otherwise it does not block: the lines changed, or the code now lives in another file.

If at least one matching rejected item blocks, the fact is skipped with reason `rejected-before` and `by` lists the blocking IDs. If none blocks, the check goes on to rule 3. Should the run then create a candidate, its result entry lists every matching rejected ID in `rejectedBefore`. The rejected items, their evidence and their links are never changed. The new candidate does not link to them: decision 6 adds no item field, and a `supersedes` link would need human review of its own.

Only the fact's own lines are hashed. Moving a function down the file does not change its hash, but editing a line inside it does, whitespace included.

## 7. Result

```js
{
  candidates: [{ id, type, key, confidence, linkId, rejectedBefore }],  // linkId null for test-spec; rejectedBefore [] unless §6.1 (A1)
  evidence:   [{ id, deduplicated }],                     // every evidence ID referenced, in first-use order
  links:      [ids],
  skipped:    [{ kind, key, reason, by }]                 // kind: "route" | "function" | "test" | "guard"
}
```

The CLI's reverse output (`src/cli-format.js`) adds ` (replaces <IDs>)` to a candidate row when `rejectedBefore` is not empty.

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
