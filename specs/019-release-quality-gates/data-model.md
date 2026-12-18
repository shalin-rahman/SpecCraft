# Data model: benchmarks and labelled sets

## Performance thresholds

From product scope §8 (performance and quality targets). The 1k run on PRs uses scaled thresholds; the 10k run uses the §8 numbers.

| Metric | How measured | 10k target | 1k PR gate |
| --- | --- | --- | --- |
| `scanFullMs` | full `sync` of the generated repo, wall clock | < 60000 | < 10000 |
| `scanPeakRssMb` | max `process.memoryUsage().rss` sampled every 50 ms during full sync | < 1024 | < 512 |
| `incrementalSyncMs` | change 50 files, run `sync` again | < 5000 | < 2000 |
| `readP95Ms` | p95 of 200 calls, alternating `getItem` and `listItems({ limit: 50 })` | < 500 | < 500 |
| `mcpP95Ms` | p95 of 200 `tools/call` requests to `spec-requirement-get` and `spec-search` against a spawned `node bin/speccraft.js mcp` | < 500 | < 500 |
| `contextMs` | p95 of 50 `buildContext({ target, budget: 4000 })` calls; the slowest call is recorded as `raw.contextMaxMs` (was the max until D-44, 2026-12-18) | < 2000 | < 2000 |
| `contextOverBudget` | count of the 50 calls where `estimatedTokens > budget` | 0 | 0 |
| `storeWriteListMs` | write 1,000 requirements to a fresh store in batches of 50, then `listItems()` (spec 008 SC-002, moved here from `npm test` on 2026-12-17) | < 2000 | < 2000 |

p95 is the value at index `ceil(0.95 * n) - 1` of the sorted samples.

## Benchmark result file

`benchmarks/results/<scale>-<YYYY-MM-DD>.json`, written with `stable-json`:

```json
{
  "schemaVersion": 1,
  "scale": 10000,
  "seed": 42,
  "startedAt": "2026-11-27T03:00:00Z",
  "environment": { "os": "linux", "cpu": "…", "cores": 4, "memoryMb": 16384, "node": "22.11.0" },
  "metrics": { "scanFullMs": 41234, "scanPeakRssMb": 612, "incrementalSyncMs": 1830, "readP95Ms": 12, "mcpP95Ms": 38, "contextMs": 410, "contextOverBudget": 0, "storeWriteListMs": 1010 },
  "raw": { "repositoryBenchmark": { "files": 10000, "nodes": 85321, "durationMs": 30211 } },
  "verdicts": { "scanFullMs": "pass", "…": "pass" },
  "pass": true
}
```

`raw.repositoryBenchmark` is the return of the existing `runRepositoryBenchmark(root, scale)`.

## Generated fixture

`generateFixture({ files, seed = 42, out })` in `benchmarks/generate-fixture.js`:

- PRNG: mulberry32 seeded with `seed`. No `Math.random`.
- File mix: 70% `.js`, 20% `.ts`, 10% `.py`, under `src/mod<k>/` folders of 50 files.
- Each file: about 60 lines; 1 to 3 imports of earlier files; 2 to 4 functions; every 10th JS file registers an Express-style route (`app.post("/api/x<k>", …)`).
- Every 5th source file gets a test file under `test/` that imports it.
- A `.spec/` store with `files / 20` approved requirements, each linked to 1 to 3 symbols, written through the service so it is valid.
- Output: `benchmarks/.generated/<files>/` when `generateFixture` is called without `out`. `npm run bench` passes `<os temp>/speccraft-bench/<scale>/` instead, outside the working tree, so tools watching the repository do not compete with the timed runs (changed 2026-12-17, spec 021). Add `benchmarks/.generated/` and `benchmarks/results/*.json` except a committed `baseline-*.json` to `.gitignore`.

## Labelled set file

`benchmarks/labelled/<name>.json`:

```json
{
  "schemaVersion": 1,
  "problem": "ambiguity",
  "description": "Vague terms in requirement statements",
  "fixture": "test/fixtures/membership-app",
  "metric": "finding",
  "reviewStatus": "draft",
  "reviewedBy": null,
  "reviewedAt": null,
  "cases": [
    { "id": "amb-001", "input": { "statement": "The system shall process membership quickly." }, "expected": ["REQ-T001|ambiguity"], "notes": "quickly has no measure" },
    { "id": "amb-002", "input": { "statement": "The system shall close a membership within 2 seconds." }, "expected": [], "notes": "negative case" }
  ]
}
```

`reviewedBy` holds the human reviewer's name, entered by that person. Agents leave it `null`.

A case may set its own `"fixture"`, which overrides the set's. Sets that need two fixtures (change-impact, context-relevance, req-to-impl, req-to-test) use this. `metric` is one of `finding`, `link`, `impact`, `candidate`, `context`.

Added 2026-12-18 while building the scorer (task T016):

- `"fixture": null` means an empty folder. The scorer runs `init` there before the adapter.
- A case may set `"files"`, an object of relative path to text. The scorer writes them into the temporary copy before it runs the adapter. The finding sets use this to bring their own `docs/requirements.md`, and the brownfield set to add small code files. Because the doc is reviewed as a file, finding keys name the section as `doc:docs/requirements.md#<section ID>`.
- A fixture may hold a `store.json` instead of a `.spec/` folder. The scorer builds the store from it through the service (`benchmarks/fixture-store.js`, human actor `fixture-owner`, the same approach as the generated fixture) and deletes `store.json` from the copy. A case with `"store": "none"` skips that and starts from an empty store, which is how the brownfield set reads the library code as software without a spec.
- The second fixture is `benchmarks/fixtures/library-app`: a small lending library with six source files (one in Python), two test files, a policy document and a `store.json` with 16 requirements, 4 rules, a workflow, 4 APIs and a decision. Some requirements have no implementation link on purpose, so that `sync` candidates and unlinked impact can be measured.
- Every case runs in a fresh temporary copy, because `reverse` and `sync` write to the store.

## Sets, keys and gates

| File | Problem (evaluation doc) | Label key | Minimum cases | Gate |
| --- | --- | --- | --- | --- |
| `ambiguity.json` | 1 ambiguity | `<itemId>\|<category>` | 20 (10 positive, 10 negative) | finding precision |
| `incompleteness.json` | 2 incompleteness | `<itemId>\|<category>` | 15 | finding precision |
| `contradiction.json` | 3 contradiction | `contradiction\|<lowerId>\|<higherId>` | 20 (10 pairs that conflict, 10 that do not) | finding precision |
| `req-to-impl.json` | 4 requirement → code | `<REQ-ID>->code:<path>#<symbol>` | 15 | report only |
| `req-to-test.json` | 5 requirement → test | `<REQ-ID>->code:<test file path>` | 15 | report only |
| `change-impact.json` | 6 change impact | `<rootId>=><affectedId>` | 20 (both input forms, two fixtures; spec 016 tasks T013) | impact recall and precision (D-26) |
| `brownfield.json` | 7 brownfield reconstruction | `<type>\|<evidence path>#<symbol>`; guards: `rule\|<path>#<symbol> if <condition>` | 30, including guard rules | candidate precision and recall |
| `context-relevance.json` | §8 context target | `<target>=><id>` (item ID or `code:` ref) with `expected.mustInclude` and `expected.irrelevant` | 20 (two fixtures; spec 015 tasks T011) | context relevance and false inclusion |

`<category>` values are the finding categories in spec 012 data model §3: `ambiguity`, `incompleteness` (for `ambiguity.json` and `incompleteness.json`) and `contradiction`. `<itemId>` is the finding target: a stored item ID or a `doc:` ref. The scorer builds one key per (target, category) pair from open findings, so two vague terms on one target count once.

## Scoring rules (`benchmarks/score.js`)

For each set, run each case through `benchmarks/adapters.js`, collect the produced keys, and call `evaluateLabels(expected, actual)`. Sum true positives, false positives and false negatives across cases, then:

| Gate | Formula | Target |
| --- | --- | --- |
| Finding precision | TP / (TP + FP) summed over ambiguity, incompleteness and contradiction | ≥ 0.80 |
| Candidate precision | brownfield TP / (TP + FP) | ≥ 0.70 |
| Candidate recall | brownfield TP / (TP + FN) | ≥ 0.60 |
| Impact recall | change-impact TP / (TP + FN) | ≥ 0.80 |
| Impact precision | change-impact TP / (TP + FP) | ≥ 0.70 |
| Context relevance | included ∩ mustInclude / mustInclude, summed over cases | ≥ 0.80 |
| False inclusion | included ∩ irrelevant / included, summed over cases | ≤ 0.15 |

A guard key (spec 013 amendment A1) adds the condition because one function can hold several guards. `<condition>` is the text `reverse` produces: secrets redacted, whitespace collapsed, trimmed (013 data model §4.5). `brownfield.json` must label every guard in its fixtures that should become a `rule`; an unlabelled guard candidate counts as a false positive.

Items in neither `mustInclude` nor `irrelevant` are neutral and count only in the false inclusion denominator.

Output: a table on stdout, `benchmarks/results/quality-<YYYY-MM-DD>.json`, exit 1 if a gate fails. `--release` also fails on any set with `reviewStatus` other than `reviewed`.

## benchmarks/adapters.js

```js
const ok = (r) => r.result ?? r;   // service calls return { result, writes, auditRecord }

export const adapters = {
  // Write c.input as docs/requirements.md in the temp copy, then review it.
  ambiguity:      async (s, c) => findingKeys(ok(await s.reviewSpec({ paths: ["docs/requirements.md"] })).findings, "ambiguity"),
  incompleteness: async (s, c) => findingKeys(ok(await s.reviewSpec({ paths: ["docs/requirements.md"] })).findings, "incompleteness"),
  contradiction:  async (s, c) => ok(await s.reviewSpec({ paths: ["docs/requirements.md"] })).findings
    .filter((f) => f.category === "contradiction")
    .map((f) => `contradiction|${[...f.targets].sort().join("|")}`),
  "req-to-impl":  async (s, c) => ok(await s.sync({ full: true })).requirements
    .flatMap((r) => r.implementation.map((i) => `${r.id}->${i.code}`)),
  "req-to-test":  async (s, c) => ok(await s.sync({ full: true })).requirements
    .flatMap((r) => r.tests.map((t) => `${r.id}->${t.code}`)),
  "change-impact": async (s, c) => {
    const report = await s.impact(c.input);          // { id } or { paths }
    const root = c.input.id ?? c.input.paths.join(",");
    return report.affected.map((a) => `${root}=>${a.id}`);
  },
  brownfield:     async (s, c) => ok(await s.reverse(c.input ?? {})).candidates.map((x) => x.key),
  "context-relevance": async (s, c) => (await s.buildContext(c.input)).included
    .map((i) => `${c.input.target}=>${i.id}`),
};

const findingKeys = (findings, category) =>
  [...new Set(findings.filter((f) => f.category === category).map((f) => `${f.targets[0]}|${category}`))];
```

Each adapter takes a service built on a temp copy of the set's `fixture` and returns an array of label keys. This is the only file that names spec 012 to 016 methods. The names and result fields come from:

| Adapter | Method (009 contract §9, methods owned by later specs) | Fields read |
| --- | --- | --- |
| ambiguity, incompleteness, contradiction | `reviewSpec` (spec 012) | `result.findings[].category`, `.targets` |
| req-to-impl, req-to-test | `sync` (spec 014) | `result.requirements[].implementation[].code`, `.tests[].code` (014 data model, verification cache) |
| change-impact | `impact` (spec 016) | `affected[].id` (016 data model, impact report) |
| brownfield | `reverse` (spec 013) | `result.candidates[].key` (013 data model, the key rows) |
| context-relevance | `buildContext` (spec 015) | `included[].id` (015 data model, manifest) |

As built, two adapters differ from the sketch above:

- `req-to-impl` scores the approved implementation links plus the `candidates` that `sync` lists for a requirement without one. Links alone would only repeat what a person already recorded.
- `context-relevance` passes `budget: 4000` unless the case input sets one.
- `change-impact` scores only rows whose path has at most two stored-link steps, "direct plus one hop" (spec 023, D-39). Code-graph steps such as `imports` and `defines` do not count as hops. Rows further away stay in the report.

Test links point at the test file, not a test node, because test node IDs fail `CODE_REF_PATTERN` (spec 014 plan, decision 9). So `req-to-test` keys name the file.
