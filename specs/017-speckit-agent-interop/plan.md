# Implementation Plan: Spec Kit interop and agent instruction files

**Branch**: `017-speckit-agent-interop` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

## Summary

Add two pure modules: `src/speckit-bridge.js` (render and parse Spec Kit `spec.md`) and `src/agent-files.js` (render and merge the agent section). The service methods `exportSpeckit`, `importSpeckit` and `generateAgentFiles` in `src/spec-service.js` do the file I/O, permission checks and audit. CLI and HTTP adapters call the service. No new dependency.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+ (D-25)
**Dependencies**: Node built-ins only (`node:fs/promises`, `node:path`, `node:crypto`)
**Depends on**: spec 008 (store, item schema, `stable-json`), spec 009 (service layer, change sets, permissions), spec 010 (CLI parser), spec 011 (HTTP router, MCP tool registry with `listToolNames()`)
**Verification**: `npm test`

## Decisions

1. Pure render and parse functions take and return strings. All file reads, writes and path checks happen in the service. This keeps the bridge testable without a temp folder.
2. Export marks every file with ID, version and body hash. This is what makes re-export safe and re-import map back to the same item.
3. Import never creates a second item for the same FR. It uses the `speckit:<path>#FR-NNN` tag to find earlier imports, and the export marker to find exported items. Changed text becomes a change set, so a human decides.
4. Imported items get confidence 0.6. It is lower than human (1.0) and higher than reverse-engineered code candidates, because a person wrote the source text.
5. Scenarios attach to the requirement only when a file has one FR. With several FRs, attaching would be a guess, so they become `TEST` items without links.
6. Agent files take tool names from the MCP registry so the text cannot drift from the server.
7. Paths: `out` and `from` go through `resolveInsideRoot` from `src/path-guard.js` (product scope §9, where path rules are listed).
8. File writes use `persistAtomically` from `src/file-job-queue.js`.

## Affected Files

- New `src/speckit-bridge.js`
- New `src/agent-files.js`
- `src/spec-service.js`: add `exportSpeckit`, `importSpeckit`, `generateAgentFiles`
- `src/cli.js`: add `export`, `import`, `agents generate` commands
- `src/http-server.js`: add the three POST routes
- New `test/speckit-bridge.test.js`, `test/agent-files.test.js`
- New fixtures `test/fixtures/speckit/001-close-membership/spec.md` (one FR, two scenarios), `test/fixtures/speckit/002-member-transactions/spec.md` (three FRs, one story with two scenarios, one `[NEEDS CLARIFICATION: …]`), `test/fixtures/speckit/003-empty/spec.md` (no FR lines)
- `docs/user-guide.md`: add an "Export to and import from Spec Kit" section and an "Agent instruction files" section

## Test Plan

Named tests and the task that adds each are in [tasks.md](tasks.md). Unit tests cover render and parse as pure functions. Service tests run against a temp copy of `test/fixtures/membership-app/` made with `fs.cp` into `os.tmpdir()`.

## Risks

- Spec Kit may change its template headings. Only the regexes and render function in `src/speckit-bridge.js` change.
- Exporting into this repo's own `specs/` would mix product knowledge with feature folders. The CLI help says to use `--out` for a separate folder when the repo also uses Spec Kit for its own work.
