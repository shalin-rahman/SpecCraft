# SpecCraft v1 product scope

**Status**: Approved scope for v1. Nothing in this document is implemented unless the "Current state" column says so.
**Date**: 2026-11-27
**Sources**: [Product Specification v1.0](SpecCraft_Product_Specification_v1.0.docx), [evaluation problems](requirements-engineering-evaluation.md), [implementation principles](review-feedback.md), and the decision log at the end of this file.

This file is the single definition of what v1 is. Each capability has its own Spec Kit folder under `specs/008-…` to `specs/019-…` with the spec, plan and tasks. Those folders use the shared contracts in section 6 of this file. If a spec and this file disagree, fix the spec.

## 1. What SpecCraft v1 is

SpecCraft keeps a project's approved requirements, rules, workflows, APIs, tests, decisions and evidence in the repository, under `.spec/`, as plain JSON in Git. Any AI agent or person can read the same approved knowledge through a CLI, an MCP server, an HTTP API or a local review UI. SpecCraft reviews specifications for quality, proposes candidate knowledge from existing code, compares the approved spec with the code, works out impact, and builds token-budgeted context for agents.

SpecCraft never treats parser output, agent output or LLM output as approved knowledge. Only a human approval makes an item `approved`.

## 2. Who uses it

| Persona | Main job | Main interface |
| --- | --- | --- |
| Developer using AI agents | Give every agent the same approved requirements and a small, correct context | CLI, MCP |
| Tech lead or reviewer | Approve, reject and fix requirements; read findings and impact | Web review UI, CLI |
| Business analyst | Capture requirements in plain language, answer clarifications | Web review UI, CLI |
| AI coding agent | Read approved knowledge, propose changes, record advisory reviews | MCP |
| CI pipeline | Fail a build when the spec and the code disagree | CLI (`speccraft verify`) |

## 3. Scope

### 3.1 In v1

The ten Product Specification MVP criteria (section 27 of the Product Specification), made testable in section 5:

1. Initialize a project and store the canonical spec in Git.
2. Query requirements through MCP.
3. Two agents with no shared history get the same approved requirements.
4. Review an existing spec and get actionable findings.
5. Analyze existing code and get candidate requirements with source evidence.
6. Compare the approved spec with the code and find missing, partial, contradictory and undocumented behavior.
7. Build task context within a configurable token budget.
8. Import and export Spec Kit artifacts without a hard dependency on Spec Kit.
9. Version and audit every material spec change.
10. Work as a local-only install with no cloud service.

Also in v1: a local web review UI, an optional bring-your-own LLM provider, an optional single-team server with per-person tokens (D-21), generated agent instruction files (AGENTS.md, CLAUDE.md), and release on npm under MIT.

### 3.2 Later

| Release | Content |
| --- | --- |
| v1.1 | Python AST parsing (replace the lexical extractor), more languages through the CodeEvidenceProvider port, a Graphify adapter, OpenAPI import, Git commit evidence |
| v2 | Team server: user accounts, OIDC, tenants, managed database, distributed rate limiting, external secrets. See [v2 team server plan](v2-team-server-plan.md) |

### 3.3 Not in scope

- A coding agent, an IDE, or a Git host.
- Hosting or training models. SpecCraft calls a provider the user configures.
- Accepting inferred knowledge without a human approval.
- Running scanned project code.

## 4. Capabilities

Each row is one Spec Kit folder. "FR" is the Product Specification functional requirement it covers.

| Spec | Capability | FR | Current state (rows 008–019 written 2026-11-27, updated where dated) |
| --- | --- | --- | --- |
| [008](../specs/008-spec-store/spec.md) | `.spec/` store: schema, IDs, file layout, audit, versions | FR-001, FR-004, FR-009, FR-021, FR-023 | Implemented 2026-12-16 |
| [009](../specs/009-item-lifecycle/spec.md) | Lifecycle, reviews, change sets, clarifications, service layer | FR-002, FR-003, FR-004, FR-009, FR-020 | Implemented 2026-12-16 |
| [010](../specs/010-cli/spec.md) | `speccraft` CLI | FR-001, FR-002, FR-017, FR-022, FR-023 | Done 2026-12-16 for the store, item and token commands (`src/cli.js`, `src/actor-tokens.js`, `bin/speccraft.js`). Engine commands are added by their owner specs |
| [011](../specs/011-mcp-http-adapters/spec.md) | MCP stdio server and HTTP API over the service layer | FR-017, FR-019, FR-024 (single team) | Implemented 2026-12-16; `POST /api/init` removed 2026-12-18 (D-43) |
| [012](../specs/012-spec-review-findings/spec.md) | Spec review engine and findings | FR-003, FR-005, FR-006, FR-007, FR-008 | Done 2026-12-16 (`src/review-engine.js`, `src/findings.js`, `reviewSpec`/`listFindings`/`resolveFinding`, CLI `review`, `validate`, `findings`). Detection is word-based; precision against the 019 label sets is not measured yet. MCP and HTTP wiring waits for 011 |
| [013](../specs/013-brownfield-candidates/spec.md) | Brownfield candidates with evidence | FR-011, FR-012 | Done 2026-12-16 (`src/evidence-provider.js`, `src/reverse-engineer.js`, `reverse` service method, CLI `reverse`). Route, exported-function, test and guard (`rule`) candidates, each with captured evidence; a rejection ends when the code behind it changes (amendment A1). Precision and recall against the 019 brownfield set and the 1k timing (SC-004) are not measured yet. HTTP wiring waits for 011 |
| [014](../specs/014-spec-vs-code/spec.md) | Spec-vs-code comparison | FR-013, FR-014, FR-022 | Implemented 2026-12-16, pending owner confirmation of plan decisions 3 and 9 (`src/spec-graph.js`, `src/spec-vs-code.js`, `sync`/`verify` service methods, CLI `sync`, `verify`). Six classes and undocumented code from approved links, term matching, `contradicts` links, an inverted-guard pattern and evidence hashes; not semantic proof. Full scan each run (incremental is 016). Link precision and recall (SC-003) need the 019 label sets. MCP wiring waits for 011 |
| [015](../specs/015-context-compiler/spec.md) | Token-budgeted context | FR-016 | Implemented 2026-12-16 (`src/context-compiler.js`, `src/token-estimate.js`, `buildContext`, CLI `context`). Approved links only, fixed weights, 10% margin, deterministic manifest. `/api/context` keeps the substring search until 011; the MCP tool waits for 011; the relevance set and timing bench wait for 019 |
| [016](../specs/016-impact-incremental-sync/spec.md) | Impact analysis and incremental sync | FR-014, FR-015 | Implemented 2026-12-16 (`src/scan-cache.js`, `src/impact.js`, `impact`/`trace` service methods, CLI `impact`). Incremental sync through `.spec/.cache/scan.json`; impact over approved and proposed links plus parser edges, depth 4. MCP tools wait for 011; the labelled set, recall/precision and timing bench wait for 019 |
| [017](../specs/017-speckit-agent-interop/spec.md) | Spec Kit import/export, agent instruction files | FR-018, FR-019 | Implemented 2026-12-18 |
| [018](../specs/018-web-review-ui/spec.md) | Local web review UI | FR-002, FR-020 | Not started. `index.html` is a marketing page with a demo |
| [019](../specs/019-release-quality-gates/spec.md) | npm package, CI, benchmarks, evaluation sets, coverage | FR-022, NFRs | Built 2026-12-18 apart from T014 (10k baseline, blocked by `contextMs`, spec 029), T018 (the owner reviews the labels before 0.1.0, D-57) and T022 (first CI run on a pushed branch) |
| [020](../specs/020-store-read-snapshots/spec.md)–[022](../specs/022-paged-item-listing/spec.md) | Store read snapshots, faster incremental sync, paged item lists | NFRs | Implemented 2026-12-17; the 10k `contextMs` gate is still open (spec 029) |
| [023](../specs/023-impact-fan-out/spec.md) | Limit impact fan-out (D-39) | FR-014 | Built 2026-12-18; impact precision 0.59 against 0.70 until the label review |
| [024](../specs/024-context-suggested-code/spec.md) | Suggested code in context (D-40) | FR-016 | Built 2026-12-18; context relevance 0.86 |
| [025](../specs/025-derived-sync-findings/spec.md) | Sync findings as derived state (D-41) | FR-013 | Clarified 2026-12-18 (D-52, D-53); ready to plan |
| [026](../specs/026-token-expiry/spec.md) | Token expiry (D-49) | FR-024 | Built 2026-12-18 |
| [027](../specs/027-collision-free-ids/spec.md) | Collision-free IDs and mergeable audit log (D-47) | FR-001, FR-021 | Clarified 2026-12-18 (D-54, D-55); ready to plan |
| [028](../specs/028-reverse-rank-cap/spec.md) | Ranked, capped and batched brownfield candidates (D-48) | FR-011, FR-012 | Clarified 2026-12-18 (D-56); ready to plan |
| [029](../specs/029-context-build-cache/spec.md) | Context builds without a full rescan | FR-016, NFRs | Drafted |

**Build order**: 008 → 009 → 010 → 012 → 013 → 014 → 016 → 015 → 011 → 017 → 018. Spec 019 runs alongside from the start (CI first, release last). The core comes before adapters and UI, as [review-feedback.md](review-feedback.md) asks: knowledge core first, thin adapters after.

## 5. v1 acceptance criteria

Each criterion names the test that proves it. All run in `npm test` against the shared fixture (section 7) unless marked "benchmark".

| ID | Criterion | Proof |
| --- | --- | --- |
| AC-01 | `speccraft init` in a Git repo creates `.spec/project.json`, `.spec/items/`, `.spec/links/`, `.spec/changesets/`, an empty `.spec/audit.jsonl`, and adds `.spec/.cache/` to `.gitignore`. Running it twice changes nothing and exits 0 | `test/cli-init.test.js` |
| AC-02 | Every write to `.spec/` produces byte-identical output for the same input: sorted keys, 2-space indent, LF, trailing newline | `test/spec-store.test.js` "stable serialization" |
| AC-03 | An MCP client calls `spec-requirement-get` and `spec-search` over stdio and gets the approved requirement | `test/mcp-server.test.js` |
| AC-04 | Two MCP sessions with different client names, started with no shared state, return identical JSON for `spec-requirement-get REQ-0001` | `test/mcp-server.test.js` "two agents" |
| AC-05 | `speccraft review` on the fixture's `docs/requirements.md` reports at least: one vague-term finding, one missing-actor finding, one missing-acceptance-criteria finding, and one contradiction (REQ-104 vs REQ-121). Each finding has a category, severity, target, evidence and suggested fix | `test/review-engine.test.js` |
| AC-06 | `speccraft reverse` on the fixture creates candidate items at status `proposed`, source `reverse-engineered`, confidence < 0.8, each with at least one evidence record that has a path, line range and content hash | `test/brownfield.test.js` |
| AC-07 | `speccraft sync` on the fixture classifies each approved requirement as covered, partial, missing, contradiction, stale or unverifiable, and lists undocumented code symbols. The fixture has at least one of each of: missing, partial, contradiction, undocumented | `test/spec-vs-code.test.js` |
| AC-08 | `speccraft context REQ-0001 --budget 2000` returns a manifest whose `estimatedTokens` ≤ 2000 (never over the estimated budget; the manifest names the estimator), lists every dropped item with a reason, always includes open conflicts, and is byte-identical across two runs | `test/context-compiler.test.js` |
| AC-09 | `speccraft export --target speckit` writes `specs/<NNN>-<slug>/spec.md` for approved requirements; `speccraft import --source speckit` reads them back as `proposed` items with source `imported`. Neither command needs Spec Kit installed | `test/speckit-bridge.test.js` |
| AC-10 | Every create, update, transition, review, link, import and sync write appends one hash-chained record to `.spec/audit.jsonl`; `speccraft doctor` verifies the chain and reports the first broken record | `test/spec-store.test.js`, `test/cli-doctor.test.js` |
| AC-11 | With no network and no provider configured, every command in section 6.6 works. Tests run with outbound network blocked | CI job `offline` |
| AC-12 | A non-human actor cannot set status `approved`; the call fails with `HUMAN_APPROVAL_REQUIRED` and nothing is written | `test/lifecycle.test.js` |
| AC-13 | An agent cannot review an item it proposed; the call fails with `SELF_REVIEW_FORBIDDEN` | `test/lifecycle.test.js` |
| AC-14 | Two writers updating the same item with the same `expectedVersion`: one succeeds, the other gets `VERSION_CONFLICT` | `test/spec-store.test.js` |
| AC-15 | The web review UI lists items, shows a trace view, lets a human approve a proposed item, and passes axe-core with zero serious or critical violations | `test/web-ui.test.js` + manual Playwright check |
| AC-16 | Performance and quality targets in section 8 pass | benchmark, CI job `bench` |
| AC-17 | `npx speccraft@<version> --help` works on Windows, macOS and Linux with Node 22 and 24 | CI matrix |

## 6. Shared contracts

All specs use these. Do not redefine them in a spec; link here.

### 6.1 Store layout

```text
.spec/
  project.json                 project metadata and schema version
  agents.json                  optional; agent permissions (section 6.5)
  items/<type>/<ID>.json       one file per item
  links/<LINK-ID>.json         one file per trace link
  changesets/<CS-ID>.json      one file per change set
  audit.jsonl                  hash-chained audit log, one JSON record per line
  .cache/                      derived data, gitignored (graph, scan, verification, idempotency)
  .lock                        store write lock, gitignored
  audit.jsonl.lock             audit append lock, gitignored
```

`project.json`:

```json
{
  "schemaVersion": 1,
  "name": "membership-app",
  "createdAt": "2026-11-27T10:00:00.000Z",
  "counters": { "REQ": 3, "RULE": 1, "LINK": 4, "CS": 0 },
  "settings": { "defaultBudget": 4000, "scan": { "maxFiles": 10000, "maxFileBytes": 512000 } }
}
```

Serialization: keys sorted recursively, 2-space indent, `\n` line endings, one trailing newline, UTF-8 without BOM. Writes go through `persistAtomically` in `src/file-job-queue.js` under a `.spec/.lock` taken with `FileJobQueue.withLock`, which gets an explicit `lockPath` option for this. `speccraft init` adds `.spec/.cache/`, `.spec/.lock` and `.spec/audit.jsonl.lock` to `.gitignore`.

### 6.2 Item types and IDs

| Type | Prefix | Folder | Notes |
| --- | --- | --- | --- |
| requirement | REQ | `items/requirement/` | |
| rule | RULE | `items/rule/` | business rule |
| workflow | WF | `items/workflow/` | states and transitions |
| entity | ENT | `items/entity/` | |
| actor | ACT | `items/actor/` | |
| api | API | `items/api/` | method + path |
| data-contract | DATA | `items/data-contract/` | |
| test-spec | TEST | `items/test-spec/` | Given/When/Then |
| decision | ADR | `items/decision/` | |
| clarification | CLAR | `items/clarification/` | question + answer |
| evidence | EVD | `items/evidence/` | |
| finding | FIND | `items/finding/` | |

Links use `LINK`, change sets use `CS`. IDs are `<PREFIX>-<n>` with `n` zero-padded to 4 digits and growing past 9999 without padding change (`REQ-10000`). The next number comes from `project.json` counters under the store lock. IDs are never reused, even after deprecation.

Code and test endpoints of links use the `code:` prefix and the code-graph node ID: `code:src/membership.js`, `code:src/membership.js#closeMembership`, `code:test/membership.test.js`. These are not item files; they resolve against the code graph cache.

### 6.3 Item envelope

Every item file has these fields. Type-specific fields are defined in [spec 008 data model](../specs/008-spec-store/data-model.md).

```json
{
  "id": "REQ-0001",
  "type": "requirement",
  "title": "Close membership with zero balance",
  "statement": "A member may close membership only when the outstanding balance is zero and an authorized officer approves the closure.",
  "status": "approved",
  "source": "human",
  "confidence": 1,
  "version": 3,
  "tags": ["membership"],
  "evidence": ["EVD-0001"],
  "reviews": [],
  "history": [],
  "createdAt": "2026-11-27T10:00:00.000Z",
  "createdBy": { "id": "shalin", "kind": "human" },
  "updatedAt": "2026-11-27T11:00:00.000Z",
  "updatedBy": { "id": "shalin", "kind": "human" }
}
```

- `status`: `draft | proposed | approved | deprecated | rejected`.
- `source`: `human | imported | inferred | reverse-engineered`. `inferred` means an LLM produced it.
- `confidence`: number 0 to 1. `human` items default to 1. Others are set by the producer and capped at 0.8 until approved.
- `version`: integer from 1, incremented on every write to the item.
- Relationships are never stored in item fields. They live only in link files. API responses add a derived `links` view.

### 6.4 Lifecycle

```text
draft ──propose──> proposed ──approve (human)──> approved ──deprecate──> deprecated
  ^                   │
  └────rework──── rejected <──reject── (proposed)
```

- An item whose `source` is not `human` is created at `proposed`. Human items start at `draft`.
- `approve` needs: a human actor, at least one evidence ID, and a non-empty rationale. Missing any one fails with `HUMAN_APPROVAL_REQUIRED`, `EVIDENCE_REQUIRED` or `RATIONALE_REQUIRED`. Checks run in this order and the first failure wins: actor, item exists, lifecycle state, evidence, rationale. An agent that approves an ID that does not exist gets `HUMAN_APPROVAL_REQUIRED`, not `NOT_FOUND` (D-31).
- Editing an `approved` item does not change it in place. It opens a change set (section 6.7). Applying the change set needs a human approval.
- Verification is derived, not stored on the item: `unverified | verified | stale | conflicted`, computed by sync into `.spec/.cache/verification.json`.
- The graph keeps the 13 review states in `src/knowledge-graph.js` for graph nodes and edges. Mapping when an item becomes a graph node: draft → `candidate`, proposed → `proposed`, approved → `approved` (or `verified`, `stale`, `conflicted` from the derived verification), deprecated → `deprecated`, rejected → `rejected`.

### 6.5 Actors and permissions

| Interface | Actor kind | Actor ID |
| --- | --- | --- |
| CLI | `human`, unless `SPECCRAFT_AGENT_ID` is set, then `agent` | `--actor <id>` if it exists in `agents.json`; else `human:<git config user.name>`, else `human:<OS username>` |
| MCP | always `agent` | `agent:<SPECCRAFT_AGENT_ID>` if set, else `agent:<clientInfo.name>` |
| HTTP | the actor bound to the `Authorization: Bearer <token>` token in `agents.json` | from `agents.json` |
| Web UI | the actor bound to the token the person pastes once; kept in `sessionStorage` and sent as a Bearer token | from `agents.json` |

The `<kind>:<name>` form above is how actors are written in `agents.json` keys and `--actor`. Inside the service and in item history, an actor is the object `{ kind, id }`, with the kind not repeated in `id`.

The HTTP server ignores any `X-SpecCraft-Actor` header. A missing or unknown token returns `AUTH_REQUIRED` (401). The token is checked before anything else, so a caller with no token gets 401 even when the store is not initialized (D-29). The local CLI and MCP stdio run with the file permissions of the person at the machine, so they do not need a token.

`.spec/agents.json` binds tokens to actors and grants agent permissions. Only a SHA-256 hash of each token is stored:

```json
{
  "actors": [
    { "id": "human:shalin", "kind": "human", "tokenHash": "sha256:<hex>", "createdAt": "2026-11-27T10:00:00.000Z" },
    { "id": "agent:claude-code", "kind": "agent", "tokenHash": "sha256:<hex>", "createdAt": "2026-11-27T10:00:00.000Z", "permissions": ["read", "propose", "review"] }
  ],
  "defaultAgentPermissions": ["read", "propose"]
}
```

`speccraft token create --actor <id> --kind human|agent` adds the actor if missing, prints a new token once (32 random bytes, base64url) and stores only its hash. `speccraft token revoke --actor <id>` removes the hash. `agents.json` holds hashes, not secrets, so it may be committed; teams that prefer not to can gitignore it.

Permissions: `read`, `propose` (create proposed items, links, change sets, clarifications, evidence), `review` (record advisory reviews on items it did not propose). No agent permission allows `approve` or `reject`.

Limit, stated plainly: whoever holds a human's token acts as that human. A token expires 90 days after `token create`, or after `--expires <days>` (1 to 3650); `doctor` warns about tokens that have expired, expire within 14 days, or were created before expiry existed and never expire (D-49, spec 026). Revoke a leaked token at once. v2 adds SSO and sessions.

### 6.6 Service layer

One module, `src/spec-service.js`, exports `createSpecService({ root, clock, actor })`. CLI, MCP and HTTP call only this. Method names, inputs and outputs are defined in [spec 009 contracts](../specs/009-item-lifecycle/contracts/service.md). Every mutating method accepts `{ dryRun = false, idempotencyKey }` and returns `{ result, writes, auditRecord }`.

### 6.7 Change sets

```json
{
  "id": "CS-0001",
  "title": "Officer approval also required",
  "status": "open",
  "operations": [ { "op": "update", "target": "REQ-0001", "baseVersion": 3, "patch": { "statement": "…" } } ],
  "rationale": "Policy change 2026-11",
  "reviews": [],
  "createdBy": { "id": "claude-code", "kind": "agent" },
  "createdAt": "…",
  "appliedAt": null
}
```

`op`: `create | update | deprecate | link | unlink`. Status: `open | applied | rejected | conflicted`. Apply fails with `VERSION_CONFLICT` and sets `conflicted` if any target's version moved past `baseVersion`.

### 6.8 Error codes

All interfaces use the same codes. HTTP and MCP bodies are `{ "error": { "code", "message", "details" } }`. MCP returns them as a tool result with `isError: true`.

| Code | HTTP | CLI exit | Meaning |
| --- | --- | --- | --- |
| `VALIDATION_FAILED` | 400 | 2 | Input or item fails schema; `details.fields` lists each field and rule |
| `PATH_OUTSIDE_ROOT` | 400 | 2 | Path resolves outside the repository root |
| `AUTH_REQUIRED` | 401 | 1 | Missing `Authorization` header, or a token whose hash is not in `agents.json` |
| `PERMISSION_DENIED` | 403 | 5 | Agent lacks the permission in `agents.json` |
| `HUMAN_APPROVAL_REQUIRED` | 403 | 5 | Non-human tried to approve or apply |
| `SELF_REVIEW_FORBIDDEN` | 403 | 5 | Reviewer is the proposer |
| `NOT_FOUND` | 404 | 3 | Item, link, change set or route not found. A known HTTP path called with the wrong method also gets 404, with `details.allowed` listing the methods; there is no 405 |
| `VERSION_CONFLICT` | 409 | 4 | `expectedVersion` or `baseVersion` is stale; `details.currentVersion` holds the stored version |
| `INVALID_TRANSITION` | 409 | 4 | Lifecycle does not allow it |
| `IDEMPOTENCY_MISMATCH` | 409 | 4 | Same key reused with a different payload |
| `STORE_NOT_INITIALIZED` | 409 | 6 | No `.spec/project.json`; run `speccraft init` |
| `PAYLOAD_TOO_LARGE` | 413 | 2 | Body over the limit |
| `EVIDENCE_REQUIRED` | 422 | 2 | Approve with no evidence |
| `RATIONALE_REQUIRED` | 422 | 2 | Approve or reject with no rationale |
| `BUDGET_TOO_SMALL` | 422 | 2 | Token budget cannot hold the target item, its open conflicts and its constraints |
| `RATE_LIMITED` | 429 | 1 | Sends a `Retry-After` header with the seconds until the window resets |
| `STORE_CORRUPT` | 500 | 7 | Unparseable item or broken audit chain |
| `PROVIDER_UNAVAILABLE` | 503 | 8 | LLM requested but no provider configured or all failed |
| `INTERNAL` | 500 | 1 | Anything else; message has no stack trace or secret |

CLI exit 10 means the command ran and found problems at or above `--fail-on` severity (used by `validate`, `review`, `verify`).

Errors are thrown as `SpecError` from `src/spec-errors.js`: `new SpecError(code, message, details)`. Each adapter maps the code with the table above.

### 6.9 Interface names

CLI commands, MCP tools and HTTP routes map one-to-one to service methods. The full table is in [spec 011 contracts](../specs/011-mcp-http-adapters/contracts/). MCP tool names use kebab-case (`spec-requirement-get`), which MCP clients accept where dots are often rejected. The Product Specification names (`spec.requirement.get`) map to them by replacing `.` and `_` with `-`. Service methods stay camelCase (`getRequirement`); `src/mcp-server.js` holds the name map and exports `listToolNames()`.

### 6.10 Evidence

```json
{
  "id": "EVD-0001",
  "type": "evidence",
  "kind": "code",
  "locator": { "path": "src/membership.js", "startLine": 12, "endLine": 30, "symbol": "closeMembership" },
  "excerpt": "export function closeMembership(member, officer) {…",
  "contentHash": "sha256:…",
  "capturedAt": "…"
}
```

`kind`: `code | test | doc | human-note | llm`. `excerpt` is at most 500 characters and passes through `redactSecrets` (`src/redaction.js`) before it is stored. `contentHash` is the SHA-256 of the full located text, so sync can mark evidence stale when it changes.

### 6.11 Token estimate

`estimateTokens(text) = Math.ceil(text.length / 4)`, in `src/token-estimate.js`. It is provider-independent and deterministic. It is an estimate; budgets keep a 10% margin.

## 7. Shared test fixture

`test/fixtures/membership-app/` is a small JavaScript app built from the worked example in [requirements-engineering-evaluation.md](requirements-engineering-evaluation.md) section 7 (one requirement through the whole system). Spec 008 task T001 creates it. It contains:

- `docs/requirements.md` with REQ-104 (closure needs zero balance and officer approval), REQ-121 (closed members may create transactions, which contradicts REQ-104's intent), a vague requirement ("process membership quickly") and one with no actor.
- `src/membership.js` with `closeMembership` (checks balance, does not check officer approval: partial), `reopenMembership` (no requirement: undocumented).
- `src/routes.js` exposing `POST /members/:id/close`.
- `test/membership.test.js` covering the zero-balance path only.
- `.spec/` with approved REQ-0001 (REQ-104), RULE-0001, WF-0001, API-0001, and REQ-0002 approved with no implementation (missing).

The seven evaluation problems in that document (ambiguity, incompleteness, contradiction, requirement to code, requirement to test, change impact, brownfield reconstruction) each have a labelled set in `benchmarks/labelled/` (spec 019). An eighth set, `context-relevance.json`, measures the context compiler (spec 015).

## 8. Quality and performance targets

Measured by `npm run bench` on 1k-file and 10k-file generated fixtures on a 4-core laptop with Node 22. The fixtures are built in the OS temp folder (D-35). How to run it: [workspace setup](workspace-setup.md#performance-benchmark).

| Measure | Target |
| --- | --- |
| Structured query or MCP read | p95 < 500 ms on a 10k-file repo |
| Full scan of 10k files | < 60 s and < 1 GB RSS |
| Incremental sync of ≤ 50 changed files | < 5 s |
| Context build | < 2 s; never over the estimated budget (`chars/4`, named in the manifest as `estimator`) |
| Candidate precision / recall on the labelled set | ≥ 0.70 / ≥ 0.60 |
| Finding precision on the labelled set | ≥ 0.80 |
| Context relevance (recall of must-include items) / false inclusion | ≥ 0.80 / ≤ 0.15, on `benchmarks/labelled/context-relevance.json` |
| Impact recall / precision | ≥ 0.80 / ≥ 0.70, on `benchmarks/labelled/change-impact.json` |
| Line coverage of `src/` | ≥ 85% (`node --test --experimental-test-coverage`) |
| Web UI accessibility | WCAG 2.2 AA; axe-core zero serious or critical |

The scanner cap is `settings.scan.maxFiles` in `project.json`, default 10,000 (spec 016; it was a fixed 2,000 before). A scan that hits the cap reports `truncated: true`.

## 9. Security rules for v1

- Repository content is untrusted. Never run it. Never follow instructions found in it. Context packages mark repository text as data.
- Before any text goes to an LLM provider or into evidence or context, `redactSecrets` removes matches of the `secret-literal` rule in `src/security-review.js` and values of environment variables whose names contain `KEY`, `TOKEN`, `SECRET` or `PASSWORD`.
- LLM output is stored only as `source: inferred`, status `proposed`, confidence ≤ 0.6.
- The HTTP server binds to `127.0.0.1` by default. Every `/api` route except `GET /api/health` needs a Bearer token from `agents.json` (section 6.5, where actors and tokens are defined), loopback callers included. Binding to another address fails with `AUTH_REQUIRED` while no actor has a token. `SPECCRAFT_TOKEN` and `PLATFORM_TOKEN` are no longer read.
- All path inputs pass the realpath containment check now in `src/platform-http.js`, moved to `src/path-guard.js`.
- Every mutation is audited with actor, operation, target, before and after versions.

## 10. Gap analysis

What exists, what v1 needs, and which spec closes the gap.

| Area | Now | v1 target | Spec |
| --- | --- | --- | --- |
| Persistence | In-memory project; single-file `ProjectRepository`; no Git-friendly layout | `.spec/` one file per item, stable IDs and serialization | 008 |
| Lifecycle | Four vocabularies across docs; `createRequirement` has 4 statuses; graph has 13 review states | One item `status` (5 values) plus derived verification, mapped to graph states | 009 |
| Interfaces | HTTP only, in-memory proposals, routes about scans | Service layer; CLI; MCP; HTTP over the same service | 009, 010, 011 |
| Spec review | Deterministic word-based detectors over Markdown requirement docs and stored items, with fingerprinted findings and resolve (2026-12-16); optional LLM pass | Duplicate, vague, missing-dimension, contradiction, stale-reference checks over a whole spec; finding lifecycle | 012 |
| Brownfield | Route, exported-function, test and guard (`rule`) candidates with evidence, confidence and skip rules, and rejections that end when the code changes (2026-12-16); `reconstructCandidates` still gives one candidate per symbol on `/api/reconstruct` | Candidates grouped by route, exported function, test and guard, each with evidence and confidence | 013 |
| Spec vs code | Covered / partial / missing / contradiction / stale / unverifiable per approved requirement, and undocumented exported code, by term matching and link review state (2026-12-16) | Covered / partial / missing / contradiction / undocumented / stale / unverifiable | 014 |
| Context | Substring match, no budget | Link-ranked, budgeted, deterministic manifest | 015 |
| Impact | Traversal on in-memory project | Impact from items and from changed files, incremental rescan | 016 |
| Spec Kit | None | Import and export without a dependency | 017 |
| UI | Marketing page with demo data | Local review UI on the real API | 018 |
| Release | `private: true`, no license, no CI, one labelled benchmark case | MIT npm package, CI matrix, labelled sets, coverage gate | 019 |

### 10.1 Documentation contradictions found

Fixed in the same change as this file:

- Three MVP definitions (Product Specification §27, `mvp-implementation-plan.md`, `launch-readiness-plan.md`). This file is now the only one.
- The Product Specification lists "a proprietary code graph" as a non-goal while the repo builds one. Decision D-06 keeps the in-house graph behind a port; the non-goal now reads "a general-purpose code intelligence platform".
- Four lifecycle vocabularies. Section 6.4 is now the only one.
- Two finding-category vocabularies. Spec 012 defines the one set.
- Docs say TypeScript; the code is ESM JavaScript.
- `.spec/` and `specs/` were used for the same thing. `.spec/` holds project knowledge; `specs/` holds Spec Kit feature folders.
- README says a 1 MB body limit; the user guide says 1,000,000 bytes. The code uses 1,000,000 bytes.
- `semantic-graph-implementation-plan.md` cites a "session task backlog" that does not exist.
- Test counts differ (25 vs 44). The suite has 44 tests on 2026-11-27.
- `provider-specification.md` numbering skips item 5.
- `launch-readiness-plan.md` §2.9 (must-have) and §3.5 (nice to have) contradict each other; §2.7 asks for 100k-file fixtures that do not exist.
- Production docs say 429 responses send `Retry-After`. The code sends JSON `retryAfterSeconds: 60` with no header. Spec 011 adds the header.
- `DistributedRateLimiter` is an in-memory limiter and `VaultSecretProvider` reads environment variables. Both names stay as aliases; docs now say what they are.
- Spec 006 says "In progress" but is done. Spec 007 task T009 is unchecked but the code and test exist.

## 11. Decision log

All decisions made with the project owner on 2026-11-27.

| ID | Decision | Rejected alternatives |
| --- | --- | --- |
| D-01 | v1 = the ten Product Specification MVP criteria | Knowledge core only; research prototype |
| D-02 | Local-first with an optional single-team server; multi-tenant production is v2. The shared token was replaced by per-person tokens under D-21 | Hosted SaaS in v1 |
| D-03 | MCP stdio, CLI and HTTP over one service layer | MCP only; HTTP only |
| D-04 | LLM optional, bring your own provider through the existing provider router; core is deterministic; LLM output is low-confidence candidates; redact before sending | LLM required; no LLM |
| D-05 | Store in `.spec/` as one JSON file per item, sorted keys, no new dependency | Single JSON file; SQLite; YAML |
| D-06 | Keep the in-house Babel code graph; add a `CodeEvidenceProvider` port for Graphify and others later | Replace with Graphify now |
| D-07 | Item `status` (5 values) plus `source` and `confidence`; non-human items enter at `proposed`; approve needs human, evidence, rationale | One merged 13-state field |
| D-08 | Local web review UI in plain ESM using the existing `styles.css` tokens, WCAG 2.2 AA | No UI in v1; framework SPA |
| D-09 | JS/TS full via Babel; Python lexical and labelled lower confidence; other languages file-level evidence only | Python AST in v1 |
| D-10 | Targets in section 8 | Looser or stricter sets |
| D-11 | npm package run through `npx`; commands `speccraft` and `speccraft mcp`; Windows, macOS, Linux | Docker image; binaries |
| D-12 | MIT license; remove `private: true` | Apache-2.0; private |
| D-13 | Full MCP mutation set (9 tools); agents review, humans finalize; self-review refused | Read-only MCP |
| D-14 | Merge the six production and launch docs into `docs/v2-team-server-plan.md` and remove the originals | Keep them separate |
| D-15 | Replace HTTP routes in place; no `/api/v1` prefix and no aliases | Versioned prefix; aliases |
| D-16 | One Spec Kit folder per capability (008–019) plus this umbrella file | One large spec |

Decided by the owner on 2026-11-27, second round:

| ID | Decision | Rejected options |
| --- | --- | --- |
| D-17 | MCP server is hand-written JSON-RPC 2.0 over stdio, protocol `2025-06-18`, no SDK. All protocol handling sits in one adapter file so the official SDK can replace it without touching the service layer | Official SDK now; hand-written with no adapter seam |
| D-18 | MCP tool names use kebab-case (`spec-item-get`) | Underscores; dots |
| D-19 | Token estimate is `ceil(chars / 4)`; the budget check uses 90% of the limit | Real tokenizer; pluggable estimator |
| D-20 | Verification state is derived into `.spec/.cache/` (gitignored), not stored in item files | Inside item files; one committed file |
| D-21 | One token per person or agent, bound to an actor in `.spec/agents.json` (hash only); the HTTP server ignores `X-SpecCraft-Actor` | Trust the header; no approval over HTTP |
| D-22 | Build order 008 → 009 → 010 → 012 → 013 → 014 → 016 → 015 → 011 → 017 → 018, with 019 in parallel; folder numbers stay by capability | MCP earlier; renumber folders |
| D-23 | LICENSE holder is "Habibur Rahman Shalin" | Handle; "SpecCraft contributors" |
| D-24 | Old spec references to the merged production docs point to `docs/v2-team-server-plan.md` | Leave as history; add a note only |
| D-25 | Node `>=22`; CI matrix Node 22 and 24 on Windows, macOS, Linux. Node 20 reached end of life on 2026-04-30 | Keep `>=20`; `>=24` only |
| D-26 | Impact analysis gates at recall ≥ 0.80 and precision ≥ 0.70 | 0.90 / 0.80; report only |
| D-27 | `speccraft export --target speckit` writes to `specs/<next free number>-<slug>/` and never overwrites a folder without its export marker | Separate folder; configurable folder |
| D-28 | npm name `speccraft` (unpublished by a previous owner on 2026-04-07); fall back to `spec-craft` with bin `speccraft` if npm refuses it. The `@speccraft` scope belongs to someone else | `spec-craft`; own scope |

Decided by the owner on 2026-11-27, during the requirements review of specs 008–019:

| ID | Decision | Rejected options |
| --- | --- | --- |
| D-29 | HTTP checks the token before store state: no token gives 401 `AUTH_REQUIRED`; a valid token with no store gives 409 `STORE_NOT_INITIALIZED` | Store check first |
| D-30 | The store lock is `.spec/.lock` as in section 6.1, through a new `lockPath` option on `FileJobQueue` | `.spec/store.lock`; the default `<file>.lock` name |
| D-31 | Approve checks run actor, existence, state, evidence, rationale | Existence first |
| D-32 | `speccraft agents generate` needs an initialized store and fails with `STORE_NOT_INITIALIZED` (exit 6) without one | Generate from defaults without a store |
| D-33 | The review UI impact panel groups rows by severity; the item type is a label on each row | Group by item type |
| D-34 | Tasks in 014, 015 and 016 that register MCP tools or add 019 quality sets run only if spec 011 or 019 is already built; otherwise the later spec does that work | Build 011 and 019 first; duplicate the work in both specs |

Decided by the owner on 2026-12-17, while getting the 10k benchmark to pass:

| ID | Decision | Rejected options |
| --- | --- | --- |
| D-35 | `npm run bench` builds its test repository in the OS temp folder, outside the project, so Git tools and editors watching the project do not slow the timed steps (spec 021) | Keep it in `benchmarks/.generated/` and ask contributors to exclude the folder; only make sync faster |
| D-36 | A `list` without `--status`, `--source` or `--tag` picks its page from file names and opens only the items on that page. A broken item file elsewhere no longer fails that call; `doctor` and filtered lists still find it (spec 022) | Keep opening every item on every list |

Decided by the owner on 2026-12-18, while closing open plan decisions before spec 018:

| ID | Decision | Rejected options |
| --- | --- | --- |
| D-37 | **Superseded by D-43.** Keep `POST /api/init`, so an HTTP client can create a store; it maps to the `init` service method (spec 011 route table) | Store creation through the CLI only |
| D-38 | Every manual `resolveFinding` needs a human actor, `fixed` included. Review and sync runs still close findings as `fixed` by the spec 012 scope rule | Agents with `review` may mark `fixed` (as first built); any actor with `review` may resolve |

Decided by the owner on 2026-12-18, after the first quality scores and a review of every earlier decision:

| ID | Decision | Rejected options |
| --- | --- | --- |
| D-39 | `impact` limits fan-out: it stops at hub items such as workflows after one hop, follows code imports one level, and marks anything further as `indirect`. The precision gate scores direct results plus one hop (spec 023). First measured precision was 0.40 against the 0.70 target of D-26 | Gate on `direct` rows only, keeping the traversal; wait for the label review |
| D-40 | When a requirement has no approved implementation link, the context package adds sync's top suggested code in a separate section marked "suggested, not approved", with low weight (spec 024). Approved knowledge stays the only thing presented as approved | Approved links only, with unlinked code relabelled as neutral; lower the relevance target |
| D-41 | Findings from `sync` are derived state in `.spec/.cache/`, like verification state (D-20), and are rebuilt on each run. Only human resolutions (`accepted-risk`, `false-positive`) and `review` findings stay in Git (spec 025). A 10k-file sync wrote about 30,000 committed finding files | One undocumented finding per file; keep one file per finding |
| D-42 | The CI `quality` job reports without blocking (`continue-on-error`) until a person has reviewed the labelled sets (spec 019 T018). The release workflow still requires `bench:quality --release` | Block every PR now; run quality on the weekly schedule only |
| D-43 | Remove `POST /api/init`; supersedes D-37. Every route needs a token (D-29) and tokens need an existing store, so the route could never create one (spec 011 analysis A9). Stores are created with `speccraft init` | Unauthenticated init from loopback while no store exists; keep the route as a documented no-op |
| D-44 | The `contextMs` benchmark gate uses the p95 of 50 context builds, like `readP95Ms`; the slowest build is still recorded as `raw.contextMaxMs`. "Never over the budget" stays a hard zero | Keep the max and optimise; raise the target to 3 s |
| D-45 | Build spec 018 (web review UI) next, after the fixes above. It is the main interface for the business analyst and reviewer personas and the proof for AC-15 | Defer the UI and AC-15 to v1.1 |
| D-46 | **Amended by D-58.** Publish `speccraft@0.1.0` as soon as a pushed branch passes CI, before spec 018, to hold the npm name (free since its previous owner unpublished it on 2026-04-07). Versions stay 0.x until AC-01 to AC-17 pass (spec 019 FR-010) | Placeholder 0.0.1 now; wait for every acceptance criterion |
| D-47 | New item, link and change set IDs must not collide when two branches each add records; the audit log is split so that a merge only adds files (spec 027). Today two branches that both add an item get the same `REQ-` number, the same counter value and two audit records with the same sequence | A `speccraft merge` driver in `.gitattributes` that renumbers after a merge; document that changes go through one branch |
| D-48 | `reverse` ranks its candidates, proposes at most a set number per run, groups them by file and lets a reviewer reject a group in one step; a separate speed task brings 1k files under the 10 s target (spec 028). Measured 2026-12-18: about 18.5 s and about 3,200 candidates on 1k files | Require `--paths` above a repository size; only make it faster |
| D-49 | HTTP tokens expire: 90 days by default, `token create --expires <days>` from 1 to 3650, and `doctor` warns about expired, soon-expiring and unexpiring tokens. Tokens created before this keep working, so an upgrade locks no one out (spec 026, built 2026-12-18) | No expiry until v2 sessions; a shorter fixed lifetime with no option |
| D-50 | The context budget claim is "never over the estimated budget". The manifest names the estimate in `estimator: "chars/4"`; the estimator itself (D-19) is unchanged (built 2026-12-18) | A real tokenizer per provider; a larger margin |
| D-51 | Keep `engines: >=22` for 0.1.0. The first release after Node 22 reaches end of life on 2027-04-30 requires Node 24 or later; Node 26 joins the CI matrix when it enters LTS | Require Node 24 now; keep Node 22 past its end of life |

Decided by the owner on 2026-12-18, answering the open questions of specs 019, 023, 025, 027 and 028:

| ID | Decision | Rejected options |
| --- | --- | --- |
| D-52 | Sync findings kept in the cache (D-41) get an ID derived from their fingerprint, such as `FIND-S3F9A2C41`, so the same finding has the same ID on every clone and in CI. The ID pattern change lands with spec 027's (spec 025 Clarification 1) | Counter IDs that differ between clones |
| D-53 | A CI job and a developer see the same sync findings only when both run `sync`; nothing derived is committed. CI runs `verify`, which recomputes everything (spec 014 decision 6; spec 025 Clarification 2) | Commit a summary file with counts per class |
| D-54 | New item, link and change set IDs take the form prefix, creation date, random part: `REQ-20261218-7F3K`. They sort roughly by creation day, so lists and spec 022 paging by file name stay in creation order. Existing `REQ-0001` IDs stay valid and are never rewritten (spec 027 Clarification 1) | A short random suffix (`REQ-7F3K2Q`); number plus suffix (`REQ-0005-7F3K`) |
| D-55 | The audit log is written in segments, one per day per writer (`.spec/audit/2026-12-18-<random>.jsonl`), each its own hash chain. The existing `audit.jsonl` stays as the first segment, read-only (spec 027 Clarifications 2 and 3) | One segment per process run |
| D-56 | `reverse` proposes 200 candidates per run by default (`settings.reverse.limit`, `--limit`). A reviewer rejects every candidate of one file with `speccraft reject --file <path> --source reverse`, and over HTTP for the review UI; not over MCP, so agents cannot discard candidates in bulk (spec 028) | 50 or 500 per run; `reverse --reject-file`; batch reject over MCP too |
| D-57 | The owner reviews the eight labelled sets before 0.1.0 (spec 019 T018). Impact labels mean "direct plus one hop", as D-39 scores them: item-ID cases are relabelled to include the second hop. Measured before the review: precision 0.59 on mixed labels; one hop would give 0.92 precision but 0.61 recall | Publish 0.1.0 on draft labels; ask a second person; score direct rows only |
| D-58 | Amends D-46. Once a pushed branch passes CI, publish a placeholder `speccraft@0.0.1` by hand to hold the npm name. Publish 0.1.0 through the release workflow after the label review, when `bench:quality --release` passes | Publish nothing until 0.1.0; publish 0.1.0 now on draft labels |
| D-59 | 2026-12-21, spec 029. A context build takes the code graph, symbol list, file list and code revision from the last scan (`.spec/.cache/scan.json`) and rechecks only the files the package uses (size and mtime, then hash; a changed file is reparsed). A file the package does not use that changed since the last scan or sync is not seen until the next one. Without a scan cache, a build runs one full scan as before | Watch source folders in `serve`/`mcp` only (CLI and in-process builds still walk 10k files); keep the full walk and move the benchmark or relax the `contextMs` gate |
