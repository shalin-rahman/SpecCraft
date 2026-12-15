# Feature Specification: `speccraft` CLI

**Feature Branch**: `010-cli`
**Created**: 2026-11-27
**Status**: Implemented 2026-12-16
**Scope**: [product scope](../../docs/product-scope.md) §6.5 (actors, permissions, tokens), §6.6 (service layer), §6.8 (error codes and exits), §6.9 (interface names)
**Covers**: FR-001, FR-002, FR-017, FR-022, FR-023; acceptance criteria AC-01, AC-10 (doctor part), AC-11, AC-17 (local part)
**Depends on**: [spec 008](../008-spec-store/spec.md) (store, errors, stable JSON), [spec 009](../009-item-lifecycle/spec.md) (service, permissions, redaction)

## Summary

Add the `speccraft` command. `bin/speccraft.js` calls `main()` in `src/cli.js`, which parses arguments, finds the repository root, resolves the actor, calls one service method, prints the result and returns an exit code. Add `src/actor-tokens.js` for the HTTP tokens that spec 011 checks. Every command, flag, output line and exit code is in [contracts/cli-commands.md](contracts/cli-commands.md).

Spec 010 implements the commands for the store and the spec 009 service methods, plus `doctor`, `audit` and `token`. Commands for engines (review, reverse, sync, impact, context, Spec Kit, serve, mcp) are fixed in the contract and added by their owner specs.

## User Scenarios & Testing

### User Story 1 - Start a store in a repo (Priority: P1)

A developer runs `speccraft init` in a Git repo and gets a working `.spec/` folder.

**Independent Test**: In a temp folder with a `.git` folder, `main(["init"])` returns 0 and creates `.spec/project.json`, `.spec/items/`, `.spec/links/`, `.spec/changesets/`, an empty `.spec/audit.jsonl`, and a `.gitignore` line `.spec/.cache/`. A second run returns 0, prints `already initialized`, and no file hash changes (AC-01).

**Acceptance Scenarios**:

1. **Given** a subfolder of a Git repo, **When** `init` runs there, **Then** the store is created at the repo root.
2. **Given** an existing `.gitignore` without the cache line, **When** `init` runs, **Then** the line is added once at the end and the rest is unchanged.

### User Story 2 - Work with items from the terminal (Priority: P1)

A developer adds, edits, proposes, approves and links items, with the same rules the service enforces.

**Independent Test**: `add requirement --title "Refund approval" --statement "..." --field kind=functional` prints `created REQ-0001` and exits 0. `approve REQ-0001` with no rationale exits 2 and prints `error: RATIONALE_REQUIRED`. With `SPECCRAFT_AGENT_ID=bot`, `approve REQ-0001 --rationale x --evidence EVD-0001` exits 5 with `HUMAN_APPROVAL_REQUIRED`.

### User Story 3 - Scripts and agents read JSON (Priority: P1)

A script runs commands with `--json` and reads one JSON document from stdout, including errors.

**Independent Test**: `show REQ-9999 --json` exits 3; stdout parses to `{ error: { code: "NOT_FOUND", … } }`; stderr is empty.

### User Story 4 - Check store health (Priority: P1)

A developer runs `speccraft doctor` after a bad merge and learns which record broke.

**Independent Test**: After editing one audit line by hand, `doctor` exits 7 and prints `FAIL  audit-chain` with the broken sequence (AC-10, doctor part). On a clean store it exits 0.

### User Story 5 - Issue a token for the HTTP API (Priority: P2)

A developer gives the web UI and an agent their own tokens.

**Independent Test**: `token create --actor agent:claude-code --kind agent` prints a 43-character token once. `agents.json` holds only `sha256:` plus 64 hex characters for that actor. `findActorByToken(root, token)` returns the entry; a wrong token returns `null`. `token revoke --actor agent:claude-code` removes the hash. Both write one audit record.

### Edge Cases

- No `.spec/project.json` and a command other than `init`, `doctor`, `--help`, `--version`: exit 6, `STORE_NOT_INITIALIZED`.
- `doctor` with no store: exit 6, and `store-initialized` is the only check that runs.
- Unknown command or flag: exit 2, usage on stderr.
- `--actor agent:x` not in `agents.json`: exit 2.
- `SPECCRAFT_AGENT_ID` set and `--actor human:y`: exit 2.
- `token create` run by an agent: exit 5.
- `git` missing or `user.name` unset: the OS user name is used.
- Windows paths: `writes` paths print with forward slashes, as the service returns them.
- Output into a closed pipe (`| head`): `EPIPE` on stdout is ignored and the exit code stays the command's.

## Requirements

### Functional Requirements

- **FR-010-01**: `main(argv, io)` returns an exit code and never calls `process.exit`. All I/O goes through `io`.
- **FR-010-02**: Root resolution follows contract §2 and runs no subprocess.
- **FR-010-03**: Actor resolution follows contract §3; `git config user.name` is the only subprocess the CLI runs, with a 2-second timeout.
- **FR-010-04**: Every command in contract §5.1 is implemented with exactly the flags listed.
- **FR-010-05**: `--json` output is the service return value or the error envelope, one document, from `stableStringify`.
- **FR-010-06**: Exit codes follow contract §7, including the `doctor` order.
- **FR-010-07**: `src/actor-tokens.js` follows contract §8. Tokens never reach logs, audit records or files; only hashes are stored.
- **FR-010-08**: Human output is redacted with `redactSecrets`.
- **FR-010-09**: `bin/speccraft.js` and the `package.json` `bin` entry exist; `npx speccraft --help` works from a packed tarball.
- **FR-010-10**: Commands other than `serve`, `mcp` and `review --llm` make no network call (AC-11).

### Key Entities

- **Command definition**: `{ path, positionals, options, mutation, needsStore, run }`, contract §5 and plan "Module contracts".
- **CLI actor**: `{ kind, id }` passed to `createSpecService`.
- **Actor token**: 32 random bytes, base64url; stored as `sha256:<hex>` in `.spec/agents.json`.

## Success Criteria

- **SC-001**: AC-01 passes in `test/cli-init.test.js`.
- **SC-002**: AC-10 doctor part passes in `test/cli-doctor.test.js`.
- **SC-003**: Every §5.1 command has at least one test in `test/cli.test.js` or `test/actor-tokens.test.js`.
- **SC-004**: `npm test` passes; no new npm dependency.
- **SC-005**: `node bin/speccraft.js --help` exits 0 on Node 22 and 24 (CI matrix from spec 019).
