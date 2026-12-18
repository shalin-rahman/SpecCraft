# Contract: `speccraft` CLI

**Feature**: [spec.md](../spec.md)
**Status**: Draft, 2026-11-27

This file is the source of truth for command names, flags, output and exit codes. The command column in [spec 011 http-routes.md](../../011-mcp-http-adapters/contracts/http-routes.md), the CLI/MCP/HTTP table, follows this file.

## 1. Entry points

```js
// src/cli.js
export async function main(argv, io = {})   // returns the exit code; never calls process.exit
// io = { cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr,
//        clock = () => new Date(), stdin = process.stdin }
export const COMMANDS                       // frozen array of command definitions (§4)
export function resolveRoot({ cwd, rootFlag })   // §2
export function resolveCliActor({ env, actorFlag, gitUserName, osUserName, agents })  // §3; agents = loadAgents(root) result, needed only for step 3
```

```js
// bin/speccraft.js
#!/usr/bin/env node
import { main } from "../src/cli.js";
process.exitCode = await main(process.argv.slice(2));
```

Spec 019 adds the Node major check (≥ 22) to `bin/speccraft.js` before the import. `package.json` gets `"bin": { "speccraft": "bin/speccraft.js" }` in spec 010.

Parsing uses `node:util` `parseArgs` with `strict: true` and `allowPositionals: true`, once per command, with that command's options plus the global ones. An unknown flag, a missing flag value or a wrong positional count gives `VALIDATION_FAILED` (exit 2) with `details: { usage }` and the command's usage line on stderr.

## 2. Root resolution

1. `--root <path>`: resolved against `cwd`. Must exist and be a directory, else `VALIDATION_FAILED`, path `root`.
2. Else walk up from `cwd` to the first folder that holds `.spec/project.json`.
3. Else walk up from `cwd` to the first folder that holds `.git` (folder or file).
4. Else `cwd`.

No subprocess is used. `init` uses the same rule, so `speccraft init` inside a subfolder of a Git repo initialises the repo root.

## 3. CLI actor

Product scope §6.5, where actors are defined, sets the rule. Exact steps:

1. Read `.spec/agents.json` with `loadAgents(root)` (spec 009) when step 3 needs it, so a corrupt `agents.json` does not stop `doctor` run without `--actor`. A missing store gives the empty config.
2. If `SPECCRAFT_AGENT_ID` is set and not empty:
   - `--actor` given and it names a `human:` entry: `VALIDATION_FAILED`, path `actor`, message "SPECCRAFT_AGENT_ID is set; cannot act as a human".
   - Else actor = `{ kind: "agent", id: slug(--actor without "agent:" prefix, or SPECCRAFT_AGENT_ID) }`.
3. Else if `--actor <kind>:<id>` is given: it must match an `actors[].id` in `agents.json`, else `VALIDATION_FAILED`, path `actor`, `details: { actor }`. Actor = `{ kind, id }` from that entry.
4. Else actor = `{ kind: "human", id: slug(gitUserName) }` when that slug is not empty.
5. Else `{ kind: "human", id: slug(osUserName) }`; if empty, `{ kind: "human", id: "unknown" }`.

`gitUserName` comes from `execFileSync("git", ["config", "user.name"], { cwd: root, timeout: 2000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })`, trimmed. Any failure gives `""`. `osUserName` is `os.userInfo().username` in a try/catch (`""` on failure). Tests pass both values in through `resolveCliActor`, so no test runs `git`.

Product scope §6.5 writes actor IDs as `human:<name>`. That is the `<kind>:<id>` key used in `agents.json` and on `--actor`. The service actor object carries the two parts apart, `{ kind: "human", id: "<name>" }`, as in spec 008 data-model §2.3, where the actor object is defined, and the spec 009 test actors.

`slug(s)`: replace each run of characters outside `[A-Za-z0-9._@-]` with `-`, trim `-` from both ends, cut to 64 characters. Example: `"Habibur Rahman Shalin"` → `"Habibur-Rahman-Shalin"`.

The CLI needs no token (product scope §6.5).

## 4. Global flags

| Flag | Type | Effect |
| --- | --- | --- |
| `--json` | boolean | Print machine output (§6) |
| `--dry-run` | boolean | Pass `dryRun: true` to a mutation. Ignored with a stderr note on read commands |
| `--idempotency-key <key>` | string | Pass to a mutation; `^[A-Za-z0-9._:-]{1,200}$` else `VALIDATION_FAILED` |
| `--actor <kind:id>` | string | §3 |
| `--root <path>` | string | §2 |
| `--help`, `-h` | boolean | Print usage for the command (or the command list) to stdout; exit 0; nothing else runs |
| `--version`, `-v` | boolean | Print `package.json` `version` and a newline; exit 0 |

`speccraft` with no arguments prints the command list to stdout and exits 0.

Global flags may also come before the command (`speccraft --root ../app list`); they are moved after the command words before parsing.

## 5. Commands

Columns: command and positionals, flags, service call, owner spec. "Owner" is the spec whose tasks add the row to `COMMANDS`; spec 010 adds rows marked 010. Every row's flags are listed here so the owner spec does not choose them. Repeatable flags use `multiple: true`. Comma lists (`--ids A,B`) are split on `,`, trimmed, empties dropped.

### 5.1 Store, items and links (spec 010)

| Command | Flags | Service call |
| --- | --- | --- |
| `init` | `--name <s>` | `init({ name }, opts)` |
| `status` | none | `getProject()` |
| `list` | `--type`, `--status`, `--source`, `--tag`, `--limit <n>`, `--cursor` | `listItems({...})` |
| `search <q>` | `--type`, `--status`, `--limit <n>` | `search({ q, type, status, limit })` |
| `show <id>` | `--type` | `getItem(id, { type })` |
| `add <type>` | `--title`, `--statement`, `--tag` (repeat), `--evidence` (repeat), `--source`, `--confidence <0..1>`, `--field <key=value>` (repeat), `--input <file.json>` | `createItem(input, opts)` |
| `edit <id>` | same as `add` except `--source`, plus `--rationale` | `updateItem(id, patch, { ...opts, rationale })` |
| `propose <id>` | `--rationale` | `transition(id, { action: "propose", rationale }, opts)` |
| `approve <id>` | `--rationale`, `--evidence` (repeat) | `transition` for items; `transitionLink` for `LINK-` IDs |
| `reject <id>` | `--rationale` | as `approve` |
| `deprecate <id>`, `rework <id>` | `--rationale` | `transition`; a `LINK-` ID gives `VALIDATION_FAILED`, path `id` |
| `review add <id>` | `--verdict` (`approve`, `request-changes`, `comment`; `reject` too for `CS-` IDs), `--comment` (required) | `addReview` for items; `reviewChangeset` for `CS-` IDs |
| `link <from> <to>` | `--type` (required), `--evidence` (repeat), `--rationale` | `createLink({...}, opts)` |
| `links` | `--from`, `--to`, `--type`, `--status` | `listLinks({...})` |
| `unlink <LINK-id>` | none | `removeLink(id, opts)` |
| `changeset create` | `--title`, `--rationale`, `--input <ops.json>` (required; a JSON array of operations) | `createChangeset({ title, rationale, operations }, opts)` |
| `changeset list` | `--status` | `listChangesets({ status })` |
| `changeset show <CS-id>` | none | `getChangeset(id)` |
| `changeset review <CS-id>` | `--verdict`, `--comment` | `reviewChangeset(id, {...}, opts)` |
| `changeset apply <CS-id>` | none | `applyChangeset(id, opts)` |
| `clarify <id> <question>` | `--tag` (repeat) | `createClarification({ target, question, tags }, opts)` |
| `clarify answer <CLAR-id>` | `--answer` (required) | `answerClarification(id, { answer }, opts)` |
| `evidence add` | `--kind`, `--path`, `--lines <start-end>`, `--symbol`, `--url`, `--excerpt`, `--model`, `--attach-to <id>` | `addEvidence(input, opts)` |
| `audit` | `--since <n>`, `--target <id>`, `--limit <n>` | `readAudit({...})` |
| `doctor` | none | `doctor()` (§7) |
| `token create` | `--actor <kind:id>` (required), `--kind human\|agent` (required) | `createToken` (§8) |
| `token revoke` | `--actor <kind:id>` (required) | `revokeToken` (§8) |
| `token list` | none | `listTokens` (§8) |

Input building rules:

- `add` and `edit`: start from the `--input` file (a JSON object, read as UTF-8, at most 1 MB else `PAYLOAD_TOO_LARGE`, bad JSON or non-object `VALIDATION_FAILED`, path `input`). Then apply `--field` pairs, then the named flags. Later wins.
- `--field key=value`: split at the first `=`. `key` must match `^[A-Za-z][A-Za-z0-9]{0,63}$`, else `VALIDATION_FAILED`, path `field`. The value is `JSON.parse(value)` when that succeeds and gives a non-string, else the raw string. So `--field priority=2` gives a number and `--field owner=ops` gives a string.
- `--confidence`, `--limit`, `--since`, `--depth`, `--budget`, `--port`: `Number(value)`; `NaN` gives `VALIDATION_FAILED`, path is the flag name. Range checks stay in the service.
- `--lines 10-20` gives `startLine: 10, endLine: 20`; `--lines 10` gives both 10. Other shapes: `VALIDATION_FAILED`, path `lines`.
- `evidence add` builds `{ kind, locator: { path, startLine, endLine, symbol, url }, excerpt, model, attachTo }`, leaving out unset keys.
- A first positional of `add` after `review` or `answer` after `clarify` is the subcommand. A path literally named `add` is written `./add` for `review`.

On `token create` and `token revoke`, `--actor` names the actor that gets or loses the token, as product scope §6.5 writes it. The person running the command is resolved by §3 steps 2, 4 and 5, skipping step 3.

### 5.2 Engines (owner specs add the rows)

| Command | Flags | Service call | Owner |
| --- | --- | --- | --- |
| `review [paths…]` | `--ids A,B`, `--llm`, `--fail-on <sev>` (default `high`) | `reviewSpec({ paths, ids, llm }, opts)`; exit 10 rule §7 | 012 |
| `validate` | `--fail-on <sev>` (default `high`) | `doctor()` then `reviewSpec({}, { dryRun: true })`; §7 | 012 |
| `findings` | `--state`, `--severity`, `--category`, `--target`, `--limit`, `--cursor` | `listFindings({...})` | 012 |
| `findings resolve <FIND-id>` | `--resolution fixed\|accepted-risk\|false-positive`, `--rationale` | `resolveFinding(id, { resolution, rationale }, opts)` | 012 |
| `reverse [paths…]` | `--kinds route,function,test,guard` | `reverse({ paths, kinds }, opts)` | 013 |
| `sync` | `--full`, `--paths a,b` | `sync({ paths, full, dryRun, idempotencyKey })` | 014 |
| `verify` | `--fail-on <sev>` (default `high`) | `verify({ failOn })`; exit 10 when `failed` | 014 |
| `trace <id>` | `--depth <n>` (default 3) | `trace(id, { depth })` | 016 |
| `impact <id>` / `impact --paths a,b` / `impact --changed` | `--paths`, `--changed` | `impact(...)`; more than one form: `VALIDATION_FAILED` | 016 |
| `context <id>` | `--budget <n>`, `--task <s>`, `--format md\|json` (default `md`) | `buildContext({ target, task, budget })` | 015 |
| `export` | `--target speckit` (required), `--out`, `--ids A,B`, `--force` | `exportSpeckit({...})` | 017 |
| `import` | `--source speckit` (required), `--from` | `importSpeckit({...})` | 017 |
| `agents generate` | `--target agents\|claude` (repeat) | `generateAgentFiles({ targets })` | 017 |
| `serve` | `--host`, `--port` | `startHttpServer({ root, host, port })` | 011 |
| `mcp` | none | `createMcpServer` on stdio with `root` from §2 | 011 |

`<sev>` is `info | low | medium | high | critical | none`. `none` never exits 10.

## 6. Output

Human output (no `--json`) goes to stdout:

| Result | Format |
| --- | --- |
| Mutation | `<verb> <id>` per changed record, for example `created REQ-0004`, `updated REQ-0004 (v3)`, `opened CS-0002`. Then each write as `  <action>  <path>`. With `--dry-run`, the first line starts `dry run: ` and nothing is written |
| One item, link or change set | `<id>  <type>  <status>  v<version>` then `title:`, `statement:` and each type field as `key: value`; arrays joined with `, ` |
| List | One line per record: `<id>  <status>  <title>` (links: `<id>  <from> -<type>-> <to>  <status>`); then `next: <cursor>` when a next page exists |
| `status` | Project name, schema version, and a count per type and status |
| `audit` | `<sequence>  <createdAt>  <actor kind:id>  <operation>  <target>  <summary>`, then `chain: verified` or `chain: BROKEN` |
| `doctor` | `ok    <name>`, `warn  <name>  <message>` (a check with `level: "warning"`, such as `tokens`, spec 026) or `FAIL  <name>  <message>` per check; a check the service skipped (message starts `skipped:`, only when the store is missing) prints `skip  <name>` |
| `token create` | The token on its own line, then `Store it now. It is shown once.` on stderr |

`--json` output goes to stdout as one JSON document and a newline, from `stableStringify`:

- mutation: `{ result, writes, auditRecord }`, the service return value unchanged;
- read: the service return value unchanged;
- `doctor`: `{ ok, checks }`;
- `token create`: `{ actor, token }`. This is the only time a token appears in output.

Errors: without `--json`, stderr gets `error: <CODE>: <message>` and, when `details` is not empty, `  details: <one-line JSON>`. With `--json`, stdout gets `toErrorEnvelope(error)` and stderr gets nothing. A non-`SpecError` is printed as `INTERNAL` with message "Internal error"; the stack goes to stderr only when `SPECCRAFT_DEBUG=1`.

Secrets: every string printed in human output passes `redactSecrets` from `src/redaction.js` (spec 009). JSON output is not redacted, because the service already redacts what it stores.

## 7. Exit codes

| Exit | When |
| --- | --- |
| 0 | Success |
| 1, 2, 3, 4, 5, 6, 7, 8 | `SpecError.exitCode` (product scope §6.8, the shared error table) |
| 10 | `review`, `validate` or `verify` ran and found a finding with severity at or above `--fail-on` |

`doctor` exit, first match wins:

1. `store-initialized` failed: 6.
2. Any of `files-valid`, `audit-chain`, `references`, `counters`, `changesets` failed: 7.
3. `node-version` or `lock` failed: 1.
4. Else 0.

`validate`: run `doctor()`; if it would exit non-zero, print its checks and exit with that code. Else run `reviewSpec({}, { dryRun: true })` and exit 10 when any finding in `result.findings` has severity at or above `--fail-on`, else 0. `validate` writes nothing.

`review`: exit 10 by the same rule on the findings recorded by the run. Severity order: `info < low < medium < high < critical`.

## 8. Actor tokens (`src/actor-tokens.js`)

```js
export async function createToken(root, { actor, kind, expiresInDays = 90 }, { clock = () => new Date(), by } = {})
  // -> { actor, token, expiresAt }   token: 32 random bytes from crypto.randomBytes, base64url (43 chars)
export async function revokeToken(root, { actor }, { clock = () => new Date(), by } = {})  // -> { actor, revoked: boolean }
  // by: the CLI actor running the command, recorded as the audit record's actor; default { kind: "system", id: "speccraft" }
export async function listTokens(root, { clock } = {})       // -> [{ id, kind, hasToken, expiresAt, expired, createdAt, permissions }]
export async function findActorByToken(root, token, { now } = {})  // -> agents.json entry or null
export function hashToken(token)                             // "sha256:" + hex sha256 of the UTF-8 token
```

- `actor` must match `^(human|agent):[A-Za-z0-9._@-]{1,64}$` and its prefix must equal `kind`, else `VALIDATION_FAILED`, path `actor`.
- Only a human CLI actor may run `createToken` and `revokeToken`. An agent actor (§3) gets `PERMISSION_DENIED`, `details: { permission: "token" }`. The check is in `src/cli.js`, before the call.
- Store must be initialised (`STORE_NOT_INITIALIZED`).
- Both writes run inside `store.withLock`: read `agents.json` with `loadAgents`, change it, check it with `validateAgents`, write it with `stableStringify` and `persistAtomically`, then `store.appendAudit`.
- `createToken`: adds `{ id: actor, kind, createdAt }` when missing (an agent gets no `permissions` key, so `defaultAgentPermissions` applies), sets `tokenHash`, replacing any old hash, and `tokenExpiresAt` = now + `expiresInDays` days. `expiresInDays` must be an integer from 1 to 3650, else `VALIDATION_FAILED`, path `expires` (spec 026). CLI `token create --expires <days>`; stderr names the expiry. Over 100 actors: `VALIDATION_FAILED`, path `actors`. Audit: `operation: "token.create"`, `target: "*"`, `summary: "token created for <actor>"`, `details: { actor, expiresAt }`.
- `revokeToken`: unknown actor gives `NOT_FOUND`, `details: { actor }`. Removes `tokenHash` and `tokenExpiresAt` and keeps the actor. `revoked: false` when there was no hash (no write, no audit). Audit: `token.revoke`, `target: "*"`, `details: { actor }`.
- `findActorByToken`: `null` for a non-string token. Hash the token and compare against each `tokenHash` with `crypto.timingSafeEqual` on equal-length buffers. Reads `agents.json` on every call. Returns `null` for a match whose `tokenExpiresAt` is at or before `now` (default the current time); an entry without `tokenExpiresAt`, created before spec 026, never expires. Never logs the token.
- No function returns or logs a `tokenHash` except `findActorByToken`, which returns the stored entry to the HTTP adapter.
- `--dry-run` and `--idempotency-key` are rejected on `token` commands with `VALIDATION_FAILED`, path `options`: a dry-run token would print a token that is never stored.

## 9. Offline rule

No command opens a network connection, except `serve` (listens only), `mcp` (stdio only) and `review --llm` (spec 012, through the provider router). AC-11, the offline check, runs every other command with network blocked.
