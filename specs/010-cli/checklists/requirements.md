# Specification Quality Checklist: `speccraft` CLI

**Purpose**: Check that the CLI spec is complete enough to implement without exploring the code, and that it matches the product scope.  
**Created**: 2026-11-27  
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Every command has its flags, service call and owner spec in [contracts/cli-commands.md](../contracts/cli-commands.md) §5.
- [x] Root and actor resolution are written as numbered steps with a slug rule and an example.
- [x] Human output, JSON output and error output are fixed per result kind (contract §6).
- [x] Exit codes match product scope §6.8, the shared error table, plus the `doctor` order and the exit 10 rule.
- [x] Token create, revoke, list and lookup have signatures, checks, errors and audit records (contract §8).
- [x] Reused code is named with its module: service, permissions, redaction, errors, stable JSON, schema, store, `persistAtomically`.
- [x] Each task names its test file, test name and assertion.
- [x] Implementation done and `npm test` passes (2026-12-16, 348 of 348).

## Analysis

- [x] AC-01 maps to `test/cli-init.test.js`; AC-10 doctor part to `test/cli-doctor.test.js`; AC-11 local part to `test/cli-offline.test.js`; AC-17 local part to `test/cli-bin.test.js`.
- [x] Command names match the spec 011 CLI/MCP/HTTP table; this contract wins on conflict.
- [x] Engine commands (012–017, 011) have flags fixed here, so owner specs only wire them.
- [x] Audit operations `token.create` and `token.revoke` added to the 008 data model §6 enum.
- [x] No new npm dependency.
- [x] Open choices recorded in plan "Decisions" 3–10: `validate` definition, `--fail-on` default, JSON errors on stdout, agent env vs `--actor`, token audit ops, token writes outside the service, root walk, actor fallback.
- [x] Owner confirms plan decisions 3 and 5 *(confirmed 2026-12-18)* (they change the CI and agent-facing behavior).
