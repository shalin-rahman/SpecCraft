# Using the local SpecCraft service

This guide covers the reference service in this repository. It runs locally and keeps scan results and proposals in memory; it is not a production deployment.

## Keep requirements in `.spec/` with the CLI

The `speccraft` command reads and changes the `.spec/` store through the same service the adapters will use ([spec 010](../specs/010-cli/spec.md)). The package is not published yet. From a checkout, run `node bin/speccraft.js`, or run `npm link` once so `speccraft` is on your path. The examples below use `speccraft`.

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

It checks that every file loads, that the audit hash chain is intact (it names the first broken record), that references point at existing records, that ID counters are ahead of the IDs in use, and that no lock is older than 10 minutes.

**Tokens for the HTTP API.** `speccraft token create --actor agent:claude-code --kind agent` prints a token once and stores only its SHA-256 hash in `.spec/agents.json`. `speccraft token revoke --actor agent:claude-code` removes it. Only a human can create or revoke tokens. The HTTP adapter that checks these tokens is spec 011 and is not built yet.

Exit codes: 0 success, 2 invalid input, 3 not found, 4 version conflict or invalid transition, 5 permission denied, 6 store not initialized, 7 store corrupt, 1 other errors. `review`, `validate` and `verify` exit 10 when they find something at or above `--fail-on`. The full table is in [contract §7](../specs/010-cli/contracts/cli-commands.md#7-exit-codes). `review`, `reverse`, `sync` and `verify` are available. `context`, `impact`, `export`, `import`, `serve`, `mcp` and the other commands listed in the contract belong to specs 011, 015, 016 and 017 and are not available yet.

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

`sync` writes `.spec/.cache/verification.json`, records one finding per result that is not `covered` (repeat runs update the same findings, and a problem that disappears is resolved as fixed), and appends one audit record. `--dry-run` shows the writes without making them, and `--json` prints the whole report. `--paths` and `--full` are accepted, but every run scans the whole repository; incremental runs come with spec 016.

In CI, use `verify`. It runs the same comparison, writes only the cache, records no findings or audit record, and exits 10 when a result is at or above `--fail-on` (`low`, `medium`, `high`, `critical` or `none`; default `high`):

```powershell
speccraft verify --fail-on high
```

If the scan stopped at its 2,000-file cap, `missing` and `undocumented` results are marked `uncertain` and their severity drops one step.

## Start the service

Use Node.js 20 or newer. In a fresh checkout, install dependencies with `npm ci` and start the service in one PowerShell window:

```powershell
npm ci
$env:PLATFORM_REPOSITORY_ROOT = (Get-Location).Path
npm run platform
```

`npm ci` replaces an existing `node_modules` folder. If this checkout is already installed, skip that command. The API listens at `http://127.0.0.1:8787` unless `PORT` is set. The configured repository root and its descendants are the only paths the service will scan. If `PLATFORM_REPOSITORY_ROOT` is unset, the server's working directory becomes the root.

Use a second PowerShell window for requests. If `PLATFORM_TOKEN` is configured for the server, send its value as a bearer token on every route except health. Without a configured token, protected routes accept loopback callers only; remote callers are rejected.

```powershell
$headers = @{}
if ($env:PLATFORM_TOKEN) {
  $headers.Authorization = "Bearer $env:PLATFORM_TOKEN"
}
```

## Scan and inspect a repository

```powershell
$body = @{ root = (Get-Location).Path } | ConvertTo-Json
$scan = Invoke-RestMethod http://127.0.0.1:8787/api/scan -Method Post -ContentType "application/json" -Headers $headers -Body $body
$scan.scan.revision
```

The scanner handles JavaScript, TypeScript, and Python source files. It skips configured dependency/build folders and a small list of secret filenames, limits a scan to 2,000 files and 512 KB per file, and does not run repository code. Its filename exclusions are not a general secret scanner.

The API rejects request bodies larger than 1,000,000 bytes. Its default limit is 60 requests per minute per peer address. These counters are local to the process; they are not shared across server instances.

Use the completed scan for repository context or candidate reconstruction:

```powershell
$body = @{ query = "membership closure" } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:8787/api/context -Method Post -ContentType "application/json" -Headers $headers -Body $body
Invoke-RestMethod http://127.0.0.1:8787/api/reconstruct -Method Post -ContentType "application/json" -Headers $headers -Body "{}"
```

Reconstruction currently emits low-confidence candidates from extracted symbols. Context uses substring matching. Neither result confirms business intent. Drift compares file hashes and reports changed, added, or removed files; it does not determine semantic specification drift.

## Submit a proposal

Proposal submission requires a scan first and the revision returned by that scan:

```powershell
$proposal = @{
  expectedRevision = $scan.scan.revision
  operation = @{ type = "review"; target = "REQ-001" }
  evidence = @()
  actor = "local-user"
} | ConvertTo-Json -Depth 8

Invoke-RestMethod http://127.0.0.1:8787/api/proposals -Method Post -ContentType "application/json" -Headers $headers -Body $proposal
```

Proposals are pending records in process memory, capped at 1,000. When the cap is reached, new proposals return HTTP 503 and earlier proposals remain available. The service does not yet provide review, approval, durable storage, or restart recovery for them. `GET /api/findings` returns the latest scan revision and these pending proposals.

## Configure model providers

Set `PROVIDER_CONFIG` to JSON text in the server environment. The example file uses local HTTP endpoints for records named `spec-kit` and `open-spec`; those names do not mean the service includes native Spec Kit or OpenSpec adapters. The implemented provider kinds are generic `http-model` and `ollama`. For non-loopback endpoints, use HTTPS and list each endpoint hostname in `allowedHosts`. Local HTTP endpoints require `allowLocal: true`.

Keep provider credentials outside source control. A provider can refer to an environment variable using `secretEnv`; health output reports provider metadata but not secret values. Enabled providers are tried in priority order and can use bounded retries. The health route reports configured providers; it does not make a live connection check.

```powershell
$env:PROVIDER_CONFIG = Get-Content .\config\providers.local.json -Raw
$env:PLATFORM_TOKEN = "use-a-secret-from-your-secret-store"
npm run platform
```

From the request window:

```powershell
$body = @{ prompt = "Review this requirement for missing actors and conditions." } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:8787/api/providers/health -Headers $headers
Invoke-RestMethod http://127.0.0.1:8787/api/providers/complete -Method Post -ContentType "application/json" -Headers $headers -Body $body
```

## Routes and production use

`HmacIdentityVerifier` and `LocalIdentityProvider` provide local HS256 and RS256 token verification in `src/local-identity.js`. The HTTP API does not use those adapters; it only applies its local `PLATFORM_TOKEN` boundary. `src/production-infrastructure.js` re-exports the current and legacy names for compatibility. Production use still requires integration with the chosen identity provider, project authorization, durable storage and audit history, external secret management, distributed rate limiting, deployment controls, and independent security review. See the [v2 team server plan](v2-team-server-plan.md) for the open work.
