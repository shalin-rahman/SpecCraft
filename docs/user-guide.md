# Using the local SpecCraft service

This guide covers the reference service in this repository: the `speccraft` CLI, the HTTP API and the MCP server, all working on a `.spec/` folder in your repository. It runs locally; it is not a production deployment.

## Keep requirements in `.spec/` with the CLI

The `speccraft` command reads and changes the `.spec/` store through the same service the HTTP API and the MCP server use ([spec 010](../specs/010-cli/spec.md)). The package is not published yet. From a checkout, run `node bin/speccraft.js`, or run `npm link` once so `speccraft` is on your path. The examples below use `speccraft`.

Create the store at the root of your Git repository. Running it from a subfolder finds the repository root, and running it twice changes nothing:

```powershell
speccraft init
```

`init` creates `.spec/project.json`, the `items`, `links` and `changesets` folders and an empty `audit.jsonl`, and adds `.spec/.cache/`, `.spec/.lock` and `.spec/audit.jsonl.lock` to `.gitignore`.

Add a requirement, give it evidence, propose it and approve it. A requirement needs a `kind` (`functional`, `non-functional`, `constraint`, `integration` or `compliance`), set with `--field`:

```powershell
speccraft add requirement --title "Refund approval" --statement "An ops lead approves refunds over 500 EUR." --field kind=functional
speccraft evidence add --kind code --path src/refunds.js --lines 10-24 --attach-to REQ-0001
speccraft propose REQ-0001
speccraft approve REQ-0001 --rationale "Matches the finance policy"
```

Approval needs a human actor, a rationale and at least one evidence item. Editing an approved item opens a change set (`opened CS-0001`) for review instead of changing the item. Use `list`, `search`, `show`, `links` and `audit` to read the store, and `--help` on any command for its flags.

Every command accepts `--json` for one JSON document on stdout (errors included), `--dry-run` to see the writes without making them, and `--root <path>` to work on another repository.

**Who you act as.** The CLI uses your `git config user.name`, or your OS user name when that is empty. An agent sets `SPECCRAFT_AGENT_ID`, which makes it an agent actor: it can propose and, with the `review` permission in `.spec/agents.json`, add advisory reviews, but it cannot approve, reject, deprecate or apply change sets.

**Check the store** after a merge or a crash:

```powershell
speccraft doctor
```

Run it rather than relying on `list` to spot damage. A plain `list` (no `--status`, `--source` or `--tag`) only opens the items on the page it shows, so a broken item file further down will not make it fail. `doctor` opens every file. It checks that every file loads, that the audit hash chain is intact (it names the first broken record), that references point at existing records, that ID counters are ahead of the IDs in use, and that no lock is older than 10 minutes.

**Tokens for the HTTP API.** `speccraft token create --actor agent:claude-code --kind agent` prints a token once and stores only its SHA-256 hash in `.spec/agents.json`. The token expires after 90 days; `--expires <days>` sets another lifetime from 1 to 3650 days. `speccraft token revoke --actor agent:claude-code` removes it. Only a human can create or revoke tokens. See [Call the HTTP API](#call-the-http-api).

Exit codes: 0 success, 2 invalid input, 3 not found, 4 version conflict or invalid transition, 5 permission denied, 6 store not initialized, 7 store corrupt, 1 other errors. `review`, `validate` and `verify` exit 10 when they find something at or above `--fail-on`. The full table is in [contract §7](../specs/010-cli/contracts/cli-commands.md#7-exit-codes). `review`, `reverse`, `sync`, `verify`, `impact`, `trace`, `context`, `export`, `import`, `agents generate`, `serve` and `mcp` are available.

### Compare the spec with the code

`sync` checks every approved requirement against the code and records what it finds as findings ([spec 014](../specs/014-spec-vs-code/spec.md)):

```powershell
speccraft sync
```

```text
REQ-0001  partial  medium  unmatched-clause
REQ-0002  missing  high
REQ-0003  contradiction  high
undocumented  low  code:src/membership.js#reopenMembership
0 covered, 1 partial, 1 missing, 1 contradiction, 0 stale, 0 unverifiable, 1 undocumented
```

Each requirement gets one class. The first one that applies wins:

| Class | When | Severity |
| --- | --- | --- |
| `contradiction` | The requirement is the `from` end of a `contradicts` link (proposed or approved) to another approved requirement, a rule or code. Or its linked code has a guard such as `if (balance === 0) throw` that rejects what a linked rule's condition (`balance = 0`) requires | high |
| `stale` | Evidence on an approved implementation or test link no longer matches the file, or the linked code is gone | medium |
| `unverifiable` | No approved implementation link, no acceptance criteria or linked rules to check, and no candidate code | low |
| `missing` | No approved implementation link | high |
| `covered` | Every clause is found in the linked code and an approved test link exists | none |
| `partial` | Anything else; the reasons say `unmatched-clause`, `no-test` or both | medium |

Only approved `implemented-in`, `implemented-by` and `implements` links count as implementation, and only approved `verified-by` or `tests` links to a test file count as tests. Proposed links show up as candidates but never cover a requirement. The `to` end of a `contradicts` link keeps its own class and lists the contradiction.

Clauses come from the `given` and `then` text of each acceptance criterion and from the `condition` of approved rules linked by `governed-by` or `constrained-by`. A clause counts as found when at least 60% of its words appear in the linked code, after splitting `camelCase`, dropping common words and trimming one suffix (`approval` → `approv`). This is word matching, not proof that the code does what the requirement says. Treat each result as a pointer for a person to check.

`undocumented` lists exported functions, classes, methods of exported classes, and routes in non-test files that no link, parent class, file-level link or evidence line range mentions.

`sync` writes `.spec/.cache/verification.json`, records one finding per result that is not `covered` (repeat runs update the same findings, and a problem that disappears is resolved as fixed), and appends one audit record. `--dry-run` shows the writes without making them, and `--json` prints the whole report.

Sync is incremental ([spec 016](../specs/016-impact-incremental-sync/spec.md)). It keeps each source file's hash, size, modification time and parse result in `.spec/.cache/scan.json`. The cache never holds file content. On the next run, a file whose size and time are unchanged is not read; a file whose size or time changed is read and hashed, and parsed again only if its hash changed. `--full` ignores the cache and parses every file. `--paths src/billing,src/routes.js` rescans only those paths and keeps the cached entries for everything else. A change to `settings.scan` or to the parser version makes the next run parse everything. `--dry-run` writes neither cache file.

In CI, use `verify`. It runs the same comparison, writes only the cache, records no findings or audit record, and exits 10 when a result is at or above `--fail-on` (`low`, `medium`, `high`, `critical` or `none`; default `high`):

```powershell
speccraft verify --fail-on high
```

A scan reads at most `settings.scan.maxFiles` source files (default 10,000) and skips files over `settings.scan.maxFileBytes` (default 512,000 bytes); both are set in `.spec/project.json`. Before spec 016 the cap was a fixed 2,000 files. If a scan stops at the cap, the report has `scan.truncated: true` and a `scan-truncated` note naming the cap, and `missing` and `undocumented` results are marked `uncertain` with their severity dropped one step.

### See what a change may affect

`impact` walks approved and proposed links, plus the parser's `defines`, `tests` and `exposes` edges, up to four steps from the change. To keep the list to what a change touches ([spec 023](../specs/023-impact-fan-out/spec.md), D-39), it reports but does not walk past:

- a workflow, actor or entity, unless it is the item you started from;
- a code file reached by a parser edge rather than a link, so two requirements implemented in the same file do not pull each other in;
- a `calls` edge, and an `imports` edge, except one that touches a changed file, so the files that import a changed file are reached one level out.

Give it one of: an item ID, a list of paths, or `--changed`:

```powershell
speccraft impact REQ-0001
speccraft impact --paths src/membership.js
speccraft sync
# ...edit files...
speccraft impact --changed
```

```text
5 items affected (1 direct), 2 tests, 0 open changesets.
changed  changed  src/membership.js
REQ-0001  direct  1  approved  LINK-0004
API-0001  indirect  2  approved  LINK-0004,LINK-0003
REQ-0004  indirect  2  proposed  LINK-0004,LINK-0005
RULE-0001  indirect  2  approved  LINK-0004,LINK-0001
WF-0001  indirect  2  approved  LINK-0004,LINK-0002
test  code:test/membership.test.js  via imports
test  code:test/membership.test.js#test:closes a membership with zero balance  via defines
```

That is the output of `speccraft impact --paths src/membership.js` on the test fixture. REQ-0003 is not listed: it is linked to code in `src/transactions.js`, which is reached only because `src/routes.js` imports both files, and impact does not walk from an importer on to its other imports. `trace` keeps the full walk over links.

Each row is an item, how it is reached (`direct` means one step from the change), the number of steps, whether every link on the path is approved, and the links on the path. A `proposed` row depends on at least one link nobody has approved yet. `--json` prints the full report, with every step of each path. The report also lists tests reached and `open` change sets that target an affected item.

`--changed` compares the working tree with `.spec/.cache/scan.json`, so it shows what changed since the last `sync`, not since the last commit. Without a cache it fails with `no-scan-cache`; run `sync` first. For a deleted file, `impact` starts from the links that name it. `impact` writes nothing, not even the cache.

These are possible effects found by following links and parser edges, not proof that something breaks. Check each one.

### Follow links from an item

`trace` follows approved and proposed links from one item, up to `--depth` steps (1 to 8, default 3). Unlike `impact`, it does not follow parser edges, so code shows up only where a link names it:

```powershell
speccraft trace RULE-0001
speccraft trace RULE-0001 --depth 1 --json
```

```text
4 items and 2 code nodes reached from RULE-0001 (depth 3).
REQ-0001  1  requirement  approved  LINK-0001
API-0001  2  api  approved  LINK-0001,LINK-0003
REQ-0004  2  requirement  approved  LINK-0001,LINK-0005
WF-0001  2  workflow  approved  LINK-0001,LINK-0002
code:src/membership.js#closeMembership  2  code  -  LINK-0001,LINK-0004
code:test/membership.test.js  2  code  -  LINK-0001,LINK-0007
```

Each row is the node, its number of steps, its type, the item's own status and the links on the path. The status is the item's, not the links': REQ-0004 is an approved item reached through LINK-0005, which is still proposed. `--json` prints each step with its link status. Without parsing, `trace` cannot tell a file from a symbol, so code nodes have type `code` and no status. `trace` writes nothing.

### Build context for an agent

`context` builds a package about one item for a coding agent, within a token budget:

```powershell
speccraft context REQ-0001 --budget 2000
speccraft context REQ-0001 --budget 2000 --task "add an officer approval check" --format json
```

It starts at the item, follows approved links up to three steps, scores what it reaches and adds the best-scoring items until the budget is used. Three sections are always in: the item itself, its open conflicts (proposed or approved `contradicts` links, and open contradiction findings) and the approved rules it is `governed-by`, `constrained-by` or `requires`. On the test fixture, REQ-0001 at 2000 tokens gives the requirement, the conflict with REQ-0004, RULE-0001, WF-0001, API-0001, the `closeMembership` function and the test file, about 690 tokens.

- **Budget.** Tokens are estimated as characters divided by four. The package stays under 90% of `--budget` to leave room for estimate error. The limit holds for this estimate, which the manifest names as `estimator: "chars/4"`; a model's own tokenizer may count more, especially for code and non-English text. Without `--budget` it uses `settings.defaultBudget` in `.spec/project.json` (4000). If the item, its conflicts and its rules alone do not fit, the command fails with `BUDGET_TOO_SMALL` and gives `minimumBudget`; at `--budget 200` REQ-0001 needs 366.
- **What was left out.** `--format json` prints the manifest: `included` with each item's section, score and token count, and `dropped` with `over-budget` or `below-min-score` for everything reached but not included. At `--budget 400`, WF-0001, API-0001 and both code blocks are dropped as `over-budget`. A code block that does not fit may be kept as a one-line reference.
- **Task.** `--task` raises the score of items whose title and statement share words with it. It never adds an item that no link reaches.
- **Suggested code.** When the item is a requirement with no approved implementation link, the package adds up to three code blocks that `sync` would suggest: proposed implementation links first, then exported functions whose names share most of the title's words. They sit in a `suggested` section with a low score, and each says `Suggested code, not approved` and why it was picked. Approve a link to make it part of the requirement ([spec 024](../specs/024-context-suggested-code/spec.md)).
- **Code.** Apart from suggested code, code comes only from approved links. An excerpt is at most 60 lines, passes through secret redaction and sits in a fenced block labelled as untrusted repository content. Only files the scanner reads are excerpted; a link to `.env`, a file outside the root or a missing file gives a reference line instead.
- **Verification.** Item headings show `verified`, `stale` or `conflicted` when `.spec/.cache/verification.json` was computed from the current store. Run `speccraft verify` for that: `sync` records findings after it writes the cache, so its cache never matches, and the manifest then says `verification: "not-run"`.

The same store and code give the same bytes, with no timestamps, so an agent pipeline can cache packages by hash. `context` writes nothing.

### Export to and import from Spec Kit

`export` writes each approved requirement as a [GitHub Spec Kit](https://github.com/github/spec-kit) feature file, so `/speckit.plan` and `/speckit.tasks` can work from it. `import` reads Spec Kit `spec.md` files as proposed items. Neither needs Spec Kit, Python or network access ([spec 017](../specs/017-speckit-agent-interop/spec.md)).

```powershell
speccraft export --target speckit                   # every approved requirement, into specs/
speccraft export --target speckit --ids REQ-0001 --out product-specs
speccraft import --source speckit                   # reads specs/*/spec.md
speccraft import --source speckit --from product-specs --dry-run
```

- **Folders.** Each requirement gets `<out>/<NNN>-<slug>/spec.md`. The number is one above the highest folder number already in `<out>`, and existing numbers are never reused. If this repository also uses Spec Kit for its own features, pass `--out` to keep product requirements out of that folder.
- **Marker.** Line 1 of an exported file is `<!-- speccraft:export id=REQ-0001 version=2 hash=sha256:… -->`. A later export rewrites the file only while its body still matches that hash. A file edited by hand is reported as `skipped-edited` unless you pass `--force`. A Git checkout that turns LF into CRLF does not count as an edit.
- **Import.** Each `FR-NNN` line becomes a requirement at status `proposed`, source `imported`, confidence 0.6, with `doc` evidence pointing at its file and line. When a file has one FR, its acceptance scenarios become that requirement's acceptance criteria. When it has several, each user story with scenarios becomes a `test-spec` item, which reviewers link by hand. `[NEEDS CLARIFICATION: …]` becomes a clarification with a proposed `derived-from` link. Nothing is approved.
- **Re-import.** Running `import` again reports unchanged lines as `unchanged` and writes nothing. A changed line opens a change set for a human to review; it never makes a second item. In a file that SpecCraft exported, `FR-001` and any `(REQ-NNNN)` line map back to the original requirement.
- **Skipped files.** Files are skipped as `no-functional-requirements`, `file-too-large` (over 1,000,000 bytes) or `not-utf8`. A single line is skipped as `not-editable` when its item is deprecated or rejected, and as `duplicate` when one import run meets the same requirement twice with different text.

What a round trip loses:

| Lost on export | Lost on import of files SpecCraft did not write |
| --- | --- |
| `source`, `confidence`, reviews, history and evidence records; the marker keeps the ID and version | Which scenarios test which FR when a file has several FRs |
| `kind` (functional, non-functional …) | Success Criteria, Assumptions, Key Entities and Edge Cases |
| Links other than `requires`, `constrained-by`, `governed-by` and links to entities | `plan.md`, `tasks.md` and `checklists/` |

### Agent instruction files

`speccraft agents generate` writes a SpecCraft section into `AGENTS.md` and `CLAUDE.md` at the repository root. The section tells a coding agent how to connect over MCP, which tools to use before changing code, and that only a human approves knowledge. `--target agents` or `--target claude` writes one file.

The section sits between `<!-- speccraft:begin -->` and `<!-- speccraft:end -->`. Text outside the markers is never changed, and the file keeps its line endings and any byte-order mark. A file without markers gets the section appended after one blank line. A file with a single marker or repeated markers fails with `VALIDATION_FAILED` and nothing is written. Tool names come from the MCP server's own list, so the text cannot name a tool that does not exist. The command needs an initialized store (decision D-32).

## Start the HTTP API

The HTTP API serves the same `.spec/` store as the CLI ([spec 011](../specs/011-mcp-http-adapters/contracts/http-routes.md)). Every route calls one service method, so lifecycle rules, permissions and errors are the same as on the command line.

Create a token for each person and agent that will call it. The token is printed once; only its SHA-256 hash is kept in `.spec/agents.json`:

```powershell
speccraft token create --actor human:alice --kind human
speccraft serve
```

`serve` prints `SpecCraft listening on http://127.0.0.1:8787` to stderr and runs until you stop it. Use `--host` and `--port` to change the address, or set `SPECCRAFT_HOST` and `SPECCRAFT_PORT` (`PORT` also works). `serve` uses the same root as other commands: `--root`, or the nearest folder above the working directory that holds `.spec/project.json`. `npm run platform` starts the same server from a checkout, with the root taken from `SPECCRAFT_ROOT` or the working directory.

The server binds to `127.0.0.1` by default. It refuses to start on any other host, such as `--host 0.0.0.0` for a shared team server, until at least one actor has a token.

## Call the HTTP API

Send `Authorization: Bearer <token>` on every `/api/` route except `GET /api/health`, also from the same machine. The token decides the actor; an `X-SpecCraft-Actor` header is ignored. A missing, unknown, revoked or expired token gives 401 `AUTH_REQUIRED`. `speccraft token list` shows when each token expires, and `speccraft doctor` prints `warn  tokens` for tokens that have expired, expire within 14 days, or have no expiry because they were created before tokens could expire. A warning does not change the `doctor` exit code. `speccraft token revoke --actor human:alice` takes effect on the next request, without a restart.

```powershell
$headers = @{ Authorization = "Bearer <token from token create>" }
Invoke-RestMethod http://127.0.0.1:8787/api/whoami -Headers $headers
Invoke-RestMethod "http://127.0.0.1:8787/api/items?type=requirement" -Headers $headers
Invoke-RestMethod http://127.0.0.1:8787/api/items/REQ-0001 -Headers $headers
```

Changes use the same rules as the CLI. An agent token can create and propose; approving needs a human token:

```powershell
$body = @{ action = "approve"; rationale = "Matches the refund policy"; evidence = @("EVD-0003") } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:8787/api/items/REQ-0005/transition -Method Post -ContentType "application/json" -Headers $headers -Body $body
```

A change returns `{ result, writes, auditRecord }`. Add `?dryRun=true` to see the planned writes without writing, and an `Idempotency-Key` header to make a retry safe. Errors use the same codes as the CLI, in `{ "error": { "code", "message", "details" } }`, with the HTTP status from the [product scope](product-scope.md) error table.

The full route list is in [http-routes.md](../specs/011-mcp-http-adapters/contracts/http-routes.md). It covers items, links, trace and impact, context, review and findings, reverse, sync and verify, change sets, clarifications, evidence and the audit log. The routes for Spec Kit export, import and agent files answer 500 `INTERNAL` until spec 017 is built.

Limits: request bodies up to 1,000,000 bytes (413 above that) and 60 requests per minute per peer address (429 with a `Retry-After` header). The rate limit is kept in process memory and is not shared between server instances.

`POST /api/scan`, `/api/reconstruct`, `/api/drift` and `/api/proposals` were removed when the API moved to the `.spec/` store, and now return 404. Use `speccraft reverse` or `POST /api/reverse` for candidates, and `speccraft sync` or `POST /api/sync` for drift. `PLATFORM_TOKEN` is no longer read.

## Connect an agent over MCP

`speccraft mcp` runs an MCP server on stdin and stdout for coding agents. Add it to your agent's MCP configuration, with the repository as the working directory:

```json
{ "command": "speccraft", "args": ["mcp"] }
```

From a checkout without `npm link`, use `{ "command": "node", "args": ["<checkout>/bin/speccraft.js", "mcp"] }`.

The server offers 19 tools ([mcp-tools.md](../specs/011-mcp-http-adapters/contracts/mcp-tools.md)). The read tools include `spec-requirement-get`, `spec-search`, `spec-trace`, `spec-impact` and `spec-context-build`. The others propose items, links, change sets, clarifications and evidence, record advisory reviews, and run review and sync. No tool approves an item or applies a change set; a person does that with the CLI or the HTTP API.

Every call runs as an agent. The agent ID is `SPECCRAFT_AGENT_ID` if set, otherwise the client name the agent sends when it connects. Agent permissions come from `.spec/agents.json`: by default an agent may read and propose, and it needs the `review` permission to add reviews. An agent never reviews its own proposals.

## Configure model providers

Set `PROVIDER_CONFIG` to JSON text in the server environment. The example file uses local HTTP endpoints for records named `spec-kit` and `open-spec`; those names do not mean the service includes native Spec Kit or OpenSpec adapters. The implemented provider kinds are generic `http-model` and `ollama`. For non-loopback endpoints, use HTTPS and list each endpoint hostname in `allowedHosts`. Local HTTP endpoints require `allowLocal: true`.

Keep provider credentials outside source control. A provider can refer to an environment variable using `secretEnv`; health output reports provider metadata but not secret values. Enabled providers are tried in priority order and can use bounded retries. The health route reports configured providers; it does not make a live connection check.

```powershell
$env:PROVIDER_CONFIG = Get-Content .\config\providers.local.json -Raw
speccraft serve
```

From a second window, with `$headers` from [Call the HTTP API](#call-the-http-api):

```powershell
$body = @{ prompt = "Review this requirement for missing actors and conditions." } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:8787/api/providers/health -Headers $headers
Invoke-RestMethod http://127.0.0.1:8787/api/providers/complete -Method Post -ContentType "application/json" -Headers $headers -Body $body
```

## Routes and production use

`HmacIdentityVerifier` and `LocalIdentityProvider` provide local HS256 and RS256 token verification in `src/local-identity.js`. The HTTP API does not use those adapters; it checks per-actor tokens against the hashes in `.spec/agents.json`. `src/production-infrastructure.js` re-exports the current and legacy names for compatibility. Production use still requires integration with the chosen identity provider, project authorization, durable storage and audit history, external secret management, distributed rate limiting, deployment controls, and independent security review. See the [v2 team server plan](v2-team-server-plan.md) for the open work.
