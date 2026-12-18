# Implementation Plan: `speccraft` CLI

**Branch**: `010-cli` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)
**Input**: [spec.md](spec.md), [contracts/cli-commands.md](contracts/cli-commands.md)

## Summary

Three new files and one `package.json` change:

- `src/cli.js`: argument parsing, root and actor resolution, the command table, output, exit codes.
- `src/actor-tokens.js`: create, revoke, list and look up HTTP tokens.
- `bin/speccraft.js`: three-line launcher.
- `package.json`: `"bin": { "speccraft": "bin/speccraft.js" }` and `"files"` left to spec 019.

**Technical context**: Node ESM, Node ≥ 22 (D-25). `node:util` `parseArgs`, `node:crypto`, `node:child_process` `execFileSync` (git only), `node:os`. No new dependency.

**Reused code**:

- `createSpecService` from `src/spec-service.js` (spec 009).
- `loadAgents`, `actorKey` from `src/agent-permissions.js` (spec 009).
- `redactSecrets` from `src/redaction.js` (spec 009).
- `SpecError`, `isSpecError`, `toErrorEnvelope`, `FINDINGS_EXIT_CODE` from `src/spec-errors.js` (spec 008).
- `stableStringify`, `parseStoredJson` from `src/stable-json.js` (spec 008).
- `validateAgents` from `src/spec-schema.js` (spec 008).
- `createSpecStore` from `src/spec-store.js` (spec 008), for `withLock` and `appendAudit` in token writes.
- `persistAtomically` from `src/file-job-queue.js` line 8.

## Decisions

Decisions marked "owner" were made by the project owner; "open" are choices made while writing this plan and still open for the owner to change.

1. **Owner (D-21)**: per-person tokens, hashed in `agents.json`; CLI needs no token.
2. **Owner (D-25)**: Node ≥ 22; the bin check is added by spec 019.
3. **Confirmed by owner 2026-12-18**: `validate` is `doctor` plus a dry-run `reviewSpec` over every stored item, with `--fail-on` default `high`. Product scope §6.8 names `validate` but does not define it.
4. **Open**: `review` and `verify` also default `--fail-on high`, so all three gates behave the same.
5. **Confirmed by owner 2026-12-18**: With `--json`, errors go to stdout as the envelope, not to stderr, so a caller reads one stream.
6. **Open**: `--actor` with `SPECCRAFT_AGENT_ID` set may not name a human. This stops an agent from picking a human identity by flag.
7. **Open**: Token writes add audit operations `token.create` and `token.revoke` with `target: "*"`. The 008 data model §6 operation enum is extended in the same change (spec 008 data-model.md updated 2026-11-27).
8. **Open**: `src/actor-tokens.js` writes `agents.json`. Spec 009 plan decision 7 says the service never writes it; that still holds, because token writes do not go through the service.
9. **Open**: Root resolution walks up for `.spec/project.json`, then `.git`, then uses `cwd`. No `git rev-parse` call.
10. **Open**: The OS user is used when `git config user.name` fails, and `unknown` when both fail, so the CLI always has an actor.

## Module contracts

### `src/cli.js`

```js
export async function main(argv, io = {})
export const COMMANDS
export function resolveRoot({ cwd, rootFlag })
export function resolveCliActor({ root, env, actorFlag, gitUserName, osUserName, agents })
export function slugActorId(value)
export function severityAtOrAbove(severity, failOn)   // failOn "none" -> false
export function doctorExitCode(report)               // contract §7 order
```

Command definition:

```js
{
  path: ["changeset", "create"],      // words before positionals
  positionals: { min: 0, max: 0, names: [] },   // max Infinity for paths…
  options: { title: { type: "string" }, ... },  // parseArgs options, globals merged in
  mutation: true,                     // passes { dryRun, idempotencyKey }
  needsStore: true,                   // false only for init, doctor
  run: async (ctx) => value           // ctx = { service, args, positionals, root, actor, io, options }
}
```

`main` steps:

1. If `argv` is empty or `argv[0]` is `--help`/`-h`: print the command list, return 0. `--version`/`-v` anywhere before a command: print version, return 0.
2. Match the longest `path` in `COMMANDS` at the start of `argv`. None: `VALIDATION_FAILED`, `details: { command: argv[0] }`.
3. `parseArgs({ args: rest, options, strict: true, allowPositionals: true })`. Parse errors become `VALIDATION_FAILED` with `details.usage`. Check positional count.
4. `--help` on the command: print usage, return 0.
5. `root = resolveRoot(...)`. When `needsStore` and `.spec/project.json` is missing: `STORE_NOT_INITIALIZED`.
6. Actor: `resolveCliActor` with `gitUserName` from `readGitUserName(root)` and `osUserName` from `readOsUserName()`, both private helpers.
7. `service = createSpecService({ root, clock: io.clock, actor })`. Run the command.
8. Print (contract §6). Return the exit code from the command (`run` may return `{ value, exitCode }` for `doctor`, `validate`, `review`, `verify`), else 0.
9. On a thrown error: print it (contract §6) and return `error.exitCode` for a `SpecError`, else 1.

Output writes use a helper that catches `EPIPE` on `io.stdout`.

### `src/cli-format.js`

```js
export function formatHuman(kind, value, { dryRun, root })    // { stdout, stderr }; kind is the command's `format` key, contract §6 table
export function formatJson(value)                              // stableStringify(value)
export function formatError(error, { json, debug })            // { stdout, stderr }
```

Kept apart from `src/cli.js` so engine specs add a format case without touching the parser.

### `src/actor-tokens.js`

Contract §8. Token bytes come from `crypto.randomBytes(32).toString("base64url")`. Tests inject nothing for randomness; they check length and charset.

## Test Plan

- `test/cli.test.js`: parser, root, actor, every §5.1 command, JSON and error output, exit codes. Calls `main(argv, io)` with `io.stdout`/`io.stderr` as string collectors, `io.env = {}` plus test values, `io.clock = FIXED_CLOCK`, `io.cwd` a temp copy from `copyFixture()` (spec 009 `test/helpers/spec-fixture.js`).
- `test/cli-init.test.js`: AC-01.
- `test/cli-doctor.test.js`: AC-10 doctor part and the exit order.
- `test/actor-tokens.test.js`: §8.
- `test/cli-bin.test.js`: spawns `node bin/speccraft.js --help` and `--version` with `execFileSync(process.execPath, …)`; checks exit 0 and output.

Every test that reaches actor resolution passes `--actor` or `SPECCRAFT_AGENT_ID`, or calls `resolveCliActor` directly, so no test depends on the machine's Git config. To do that through `main`, `io` accepts `gitUserName` and `osUserName` overrides (undocumented for users; used only by tests).

## Risks

- `parseArgs` `strict` rejects `-1` style negative numbers as flags. No v1 flag takes a negative number.
- Windows console code pages: output is UTF-8; titles with non-ASCII text may show wrong in old consoles. Not fixed in v1.
- `execFileSync("git")` may be slow on a cold start. The 2-second timeout bounds it.
