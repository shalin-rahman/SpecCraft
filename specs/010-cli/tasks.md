# Tasks: `speccraft` CLI

**Input**: [spec.md](spec.md), [plan.md](plan.md), [contracts/cli-commands.md](contracts/cli-commands.md)
**Status**: Implemented 2026-12-16
**Prerequisite**: spec 008 and spec 009 tasks done (store, service, `test/helpers/spec-fixture.js`).

Every CLI test calls `main(argv, io)` with collectors for `stdout` and `stderr`, `env` set per test, `clock: FIXED_CLOCK`, `cwd` a temp copy from `copyFixture()`, and `gitUserName: "Test User"`, `osUserName: "tester"` unless the test says otherwise. Put a `runCli(argv, { env, cwd })` helper returning `{ code, stdout, stderr }` in `test/helpers/cli.js` (no tests in that file).

## Phase 1: Skeleton

- [x] T001 Create `bin/speccraft.js` (contract §1) and add `"bin": { "speccraft": "bin/speccraft.js" }` to `package.json`. Update `package-lock.json` with `npm install --package-lock-only`.
  - Check: `node bin/speccraft.js --version` prints the `package.json` version.

- [x] T002 Create `test/helpers/cli.js` with `runCli`.
  - Check: used by T004–T016; no `test(...)` calls in the file.

- [x] T003 Create `src/cli.js` with `main`, `COMMANDS` (empty), `resolveRoot`, `slugActorId`, `resolveCliActor`, `severityAtOrAbove`, `doctorExitCode`, and `src/cli-format.js` with `formatError`. Tests in `test/cli.test.js`:
  - › `no arguments prints the command list` → code 0, stdout contains `Usage: speccraft <command>`.
  - › `unknown command exits 2` → `main(["frobnicate"])` code 2, stderr starts `error: VALIDATION_FAILED`.
  - › `--version prints version` → stdout equals version + `"\n"`.
  - › `slug keeps allowed characters` → `slugActorId("Habibur Rahman Shalin")` is `"Habibur-Rahman-Shalin"`; `slugActorId("  a//b  ")` is `"a-b"`; 80 letters cut to 64.
  - › `root walks up to .spec` → `resolveRoot({ cwd: <fixture>/src/deep })` is the fixture root.
  - › `root walks up to .git when no store` → temp dir with `.git` folder and `a/b`, cwd `a/b` → temp dir.
  - › `root flag must exist` → `--root ./missing` throws `VALIDATION_FAILED`, path `root`.
  - › `actor from git name` → `{ kind: "human", id: "Test-User" }`.
  - › `actor from OS name when git empty` → `gitUserName: ""` → id `"tester"`; both empty → `"unknown"`.
  - › `agent env makes an agent` → env `SPECCRAFT_AGENT_ID=bot` → `{ kind: "agent", id: "bot" }`.
  - › `agent env refuses human actor flag` → env set plus `--actor human:dev@example.com` → `VALIDATION_FAILED`, path `actor`.
  - › `actor flag must exist in agents.json` → `--actor agent:nope` → `VALIDATION_FAILED`, `details.actor`.
  - › `actor flag picks entry` → `.spec/agents.json` written by the test with a `human:dev@example.com` entry (`writeAgents` writes agent entries only); `--actor human:dev@example.com` → `{ kind: "human", id: "dev@example.com" }`.
  - › `human: prefix becomes kind` → `--actor human:dev@example.com` gives `kind: "human"` and `id: "dev@example.com"`, with no `human:` prefix.
  - › `bare --actor without kind` → `--actor dev@example.com` → `VALIDATION_FAILED`, path `actor`.
  - › `severity gate` → `severityAtOrAbove("high","high")` true, `("medium","high")` false, `("critical","none")` false.
  - Check: `npm test` passes.

## Phase 2: Store commands (US1, US4)

- [x] T004 [US1] Add `init` (contract §5.1). Human output: `initialized <root>` then the writes, or `already initialized` when `created` is false. Tests in `test/cli-init.test.js`:
  - › `init creates the store` → empty temp dir with `.git`: code 0; `.spec/project.json`, `.spec/items/`, `.spec/links/`, `.spec/changesets/` exist; `.spec/audit.jsonl` exists with size 0; `.gitignore` contains `.spec/.cache/`, `.spec/.lock` and `.spec/audit.jsonl.lock` (AC-01).
  - › `init twice changes nothing` → snapshot of every file hash (`.gitignore` included) equal before and after the second run; second run code 0 and stdout `already initialized`.
  - › `init from subfolder uses repo root` → cwd `<tmp>/pkg/a` with `<tmp>/.git` → `<tmp>/.spec/project.json` exists.
  - › `init keeps existing gitignore lines` → `.gitignore` `node_modules/\n` becomes `node_modules/\n.spec/.cache/\n.spec/.lock\n.spec/audit.jsonl.lock\n`.
  - › `init --json` → stdout parses to `{ result: { created: true, project }, writes, auditRecord: null }`.
  - › `agent cannot init` → env `SPECCRAFT_AGENT_ID=bot` → code 5.
  - Check: AC-01 covered.

- [x] T005 [US4] Add `doctor` with `doctorExitCode`. Tests in `test/cli-doctor.test.js`:
  - › `clean store passes` → code 0, every line starts `ok`.
  - › `broken audit line exits 7` → run two `add` commands (the fixture audit log is empty), then change the `summary` of audit record 2 by hand → code 7, stdout has `FAIL  audit-chain` and `2` (AC-10).
  - › `no store exits 6` → code 6, only `store-initialized` reported as `FAIL`; the checks the service skipped print `skip  <name>`.
  - › `stale lock exits 1` → `.spec/.lock` with mtime 11 minutes ago → code 1.
  - › `data failure beats lock` → broken audit plus stale lock → code 7.
  - › `doctor --json` → stdout parses to `{ ok: false, checks: [...] }` with `name` keys.

- [x] T006 [US2] Add `status`, `list`, `search`, `show`, `links`, `audit`. Tests in `test/cli.test.js`:
  - › `status prints counts` → stdout contains the project name and `requirement`.
  - › `list filters by status` → `list --status approved` prints only approved fixture items, one per line.
  - › `list prints next cursor` → `list --limit 1` stdout ends with a `next: ` line.
  - › `show missing exits 3` → `show REQ-9999` code 3, stderr `error: NOT_FOUND`.
  - › `show --json missing` → code 3, stdout parses to `{ error: { code: "NOT_FOUND" } }`, stderr empty.
  - › `audit prints chain state` → last line `chain: verified`.
  - › `limit must be a number` → `list --limit ten` code 2, `details.path` `limit`.
  - › `no store exits 6` → `list` in an empty temp dir → code 6.

## Phase 3: Item and link commands (US2, US3)

- [x] T007 [US2] Add `add` and `edit` with the input building rules (contract §5.1). Tests:
  - › `add creates a requirement` → stdout first line `created REQ-<n>`; `.spec/items/requirement/REQ-<n>.json` exists.
  - › `add field parses JSON values` → `--field kind=functional --field actors=["ops","admin"]` → stored `kind` is `"functional"`, `actors` is the array. `--field priority=2` reaches the service as the number 2 and fails the 008 enum with path `priority`. (Analyze 2026-12-16: the 008 schema requires requirement `kind`, makes `priority` an enum and rejects unknown fields such as `owner`, so every `add requirement` test passes `--field kind=functional`.)
  - › `add input file then flags` → `--input req.json` with title `A`, plus `--title B` → stored title `B`.
  - › `add input too large` → 1 MB + 1 byte file → code 2, `PAYLOAD_TOO_LARGE`.
  - › `bad field key` → `--field 1x=2` → code 2, path `field`.
  - › `add --dry-run writes nothing` → snapshot unchanged; stdout starts `dry run: `.
  - › `edit approved opens changeset` → `edit <approved id> --title X --rationale R` → stdout `opened CS-<n>`.
  - › `edit with idempotency key twice` → same key twice → one audit record added.

- [x] T008 [US2] Add `propose`, `approve`, `reject`, `deprecate`, `rework`, with `LINK-` dispatch. Tests:
  - › `approve without rationale` → code 2, `RATIONALE_REQUIRED`.
  - › `agent cannot approve` → env `SPECCRAFT_AGENT_ID=bot`, item created by that agent → code 5, `HUMAN_APPROVAL_REQUIRED`; snapshot unchanged.
  - › `approve link` → a link the test creates as proposed (the fixture has none), `approve LINK-<n> --rationale R --evidence EVD-<n>` → link status `approved`.
  - › `deprecate link rejected` → `deprecate LINK-0001` → code 2, path `id`.

- [x] T009 [US2] Add `review add` (item and `CS-` dispatch), `link`, `unlink`. Tests:
  - › `review add records advisory review` → agent B with `review` permission → stored review `advisory: true`.
  - › `self review exits 5` → `SELF_REVIEW_FORBIDDEN`.
  - › `link requires type` → `link REQ-0001 API-0001` with no `--type` → code 2.
  - › `unlink by agent of others link` → code 5.

- [x] T010 [US2] Add `changeset create|list|show|review|apply`, `clarify`, `clarify answer`, `evidence add`. Tests:
  - › `changeset create from file` → `--input ops.json` with one update op → `opened CS-<n>`.
  - › `changeset create needs input` → code 2.
  - › `changeset apply by agent` → code 5.
  - › `changeset apply conflict` → change the target first → code 4, `VERSION_CONFLICT`.
  - › `clarify creates question` → `clarify REQ-0001 "Who approves?"` → `created CLAR-<n>`.
  - › `clarify answer` → `clarify answer CLAR-<n> --answer "Ops lead"` → state `answered`.
  - › `evidence add code` → `--kind code --path src/app.js --lines 1-3` → `created EVD-<n>`.
  - › `evidence lines shape` → `--lines 3-` → code 2, path `lines`.

- [x] T011 [US3] JSON and error output (contract §6). Tests:
  - › `mutation json is service result` → `add … --json` parses to keys `result`, `writes`, `auditRecord`.
  - › `internal error hides message` → a command `run` that throws `new Error("secret path")` (test-only entry pushed onto a copy via `main(argv, { commands })`) → stderr `error: INTERNAL: Internal error`, no `secret path`.
  - › `human output is redacted` → item title containing `AKIAABCDEFGHIJKLMNOP` → `show` stdout has `[REDACTED]`.
  - › `EPIPE is ignored` → stdout collector that throws `{ code: "EPIPE" }` → code still 0.
  - Check: `main` accepts `io.commands` only for tests; documented in plan "Test Plan".

## Phase 4: Tokens (US5)

- [x] T012 [US5] Create `src/actor-tokens.js` (contract §8). Tests in `test/actor-tokens.test.js`:
  - › `create stores only a hash` → token matches `^[A-Za-z0-9_-]{43}$`; `agents.json` contains `sha256:` + 64 hex and not the token.
  - › `create adds the actor` → new `agent:claude-code` entry with no `permissions` key.
  - › `create replaces old hash` → second create → old token not found, new one found.
  - › `find by token` → returns the entry; wrong token → `null`; `null` input → `null`.
  - › `revoke removes hash` → then `findActorByToken` → `null`; actor still listed.
  - › `revoke without hash` → `{ revoked: false }`, audit length unchanged.
  - › `revoke unknown actor` → `NOT_FOUND`.
  - › `kind must match prefix` → `{ actor: "agent:x", kind: "human" }` → `VALIDATION_FAILED`.
  - › `writes one audit record` → create → last record `operation: "token.create"`, `target: "*"`, `details.actor`, and the token string is not in `audit.jsonl`.
  - › `101st actor rejected` → `VALIDATION_FAILED`, path `actors`.

- [x] T013 [US5] Add `token create|revoke|list` to `src/cli.js`. Tests in `test/cli.test.js`:
  - › `token create prints once` → stdout is one line, the token; stderr `Store it now. It is shown once.`
  - › `agent cannot create token` → env `SPECCRAFT_AGENT_ID=bot` → code 5, `details.permission` `token`.
  - › `token dry run refused` → `--dry-run` → code 2, path `options`.
  - › `token list hides hashes` → stdout has no `sha256:`.

- [x] T014 Add `token.create` and `token.revoke` to the audit `operation` enum in `src/spec-schema.js` (008 data model §6, already updated in the spec).
  - Check: T012 audit test passes; existing store tests pass.
  - Analyze 2026-12-16: the code has no audit `operation` enum (`appendAudit` does not check it), so no source change is needed; the data model already lists both operations.

## Phase 5: Launcher and offline

- [x] T015 Tests in `test/cli-bin.test.js`:
  - › `bin help exits 0` → `execFileSync(process.execPath, ["bin/speccraft.js", "--help"])` stdout contains `Usage: speccraft`.
  - › `bin version` → stdout equals version + `"\n"`.
  - › `bin passes exit code` → `bin/speccraft.js show REQ-1 --root <empty tmp>` exits 6 (`spawnSync` status).

- [x] T016 Offline check for AC-11: `test/cli-offline.test.js` runs `init`, `add`, `list`, `show`, `approve`, `doctor`, `audit` through `main` with `globalThis.fetch` replaced by a function that throws and `net.Socket.prototype.connect` patched to throw; every command keeps its normal exit code. Spec 019 adds the CI job that blocks the network for the whole suite.

## Phase 6: Converge

- [x] T017 Update `docs/user-guide.md` with a CLI section: install, `init`, `add`, `approve`, `doctor`, `token create`, exit codes table (link to contract §7).
- [x] T018 Tick `checklists/requirements.md`; run `npm test`; update product scope §4 status for 010. Result 2026-12-16: 348 of 348 pass on Node 26.15.0 (255 before this spec); `git diff --check` clean.
