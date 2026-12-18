# Tasks: Spec Kit interop and agent instruction files

**Input**: [spec.md](spec.md), [plan.md](plan.md), [contracts/](contracts/)
**Format**: `[ID] [P?] [Story] Description`. `[P]` can run in parallel with other `[P]` tasks in the same phase.
**Status**: T001–T014 done 2026-12-18. `npm test`: 907 tests pass (77 added by this spec and by the deferred 013, 014 and 015 adapter tasks).
**Prerequisite**: specs 008, 009 and 010 implemented; spec 011 router and MCP registry implemented for T011 and T012.

## Analysis (2026-12-18)

Checked against the code before implementing. Each contradiction was resolved in favour of the existing store contract or an owner decision; the contracts now say so.

- A1. FR-009's tag `speckit:<path>#FR-NNN` breaks the spec 008 tag pattern `^[a-z0-9][a-z0-9-]{0,39}$`. Tags are now `speckit` plus `speckit-<24 hex of sha256(key)>`. The `speckit-feature:<title>` tag is dropped for the same reason.
- A2. The parser's `AC-<story>-<n>` IDs break the spec 008 patterns `^AC-\d+$` and `^SC-\d+$`. Stored items are renumbered `AC-<n>` and `SC-<n>`.
- A3. contracts/service-methods.md and T009 said generate works without a store; decision D-32 (2026-11-27) and this spec's Edge Cases say it fails with `STORE_NOT_INITIALIZED`. D-32 wins. Generate's audit record uses `operation: "export"`, because the 008 list has no agent-files operation.
- A4. contracts/service-methods.md said each imported item gets its own audit record; FR-016 and AC-10 say one record per write batch. Import writes one `import` record.
- A5. The schema requires `kind` on requirements and `level` on test-specs; the mapping gave neither. Imported FRs are `functional`; story test-specs are `e2e`.
- A6. SC-003 imports exported files into a store that lacks the marker IDs; the mapping did not say what happens. Such FRs are keyed by `ref:<ID>`, so a requirement repeated across exported files is created once.

Still open for the owner (see the checklist): the `export` audit operation, the change set title `Import <path>`, and A1–A6 above.

## Phase 1: Fixtures

- [x] T001 [P] Create `test/fixtures/speckit/001-close-membership/spec.md`, `002-member-transactions/spec.md` and `003-empty/spec.md` as listed in plan.md. Use the template headings from `.specify/templates/spec-template.md`.

## Phase 2: Pure bridge (US1, US2)

- [x] T002 [P] [US1] In `src/speckit-bridge.js` implement `slugify`, `nextFolderNumber`, `readExportMarker`. Tests in `test/speckit-bridge.test.js`:
  - `slugify lowercases and joins with hyphens` ("Close Membership: Zero Balance!" → `close-membership-zero-balance`)
  - `slugify cuts to 40 characters without trailing hyphen`
  - `slugify returns requirement for empty input`
  - `nextFolderNumber returns 001 for an empty folder`
  - `nextFolderNumber returns one above the highest prefix` (`["001-a","019-b","notes"]` → `020`)
  - `readExportMarker returns null for files without a marker`
- [x] T003 [US1] Implement `renderSpeckitSpec(item, related, { folder })` per [contracts/speckit-mapping.md](contracts/speckit-mapping.md). Tests:
  - `render follows template heading order`
  - `render maps priority critical and high to P1, medium to P2, low to P3`
  - `render writes one numbered scenario per acceptance criterion`
  - `render writes a placeholder line when there are no acceptance criteria`
  - `render lists linked rules under Edge Cases with their IDs`
  - `render is byte-identical across two calls`
  - `marker hash equals sha256 of the body`
- [x] T004 [US2] Implement `parseSpeckitSpec(text, { path })`. Tests:
  - `parse reads FR lines with line numbers`
  - `parse reads Given When Then scenarios per user story`
  - `parse maps P1 to high and P3 to low`
  - `parse extracts NEEDS CLARIFICATION and removes it from the statement`
  - `parse reads REQ suffixes on FR lines as refId`
  - `parse of render output returns the original statement and criteria` (round trip on pure functions)
  - `parse handles CRLF input`

## Phase 3: Service methods (US1, US2)

- [x] T005 [US1] Add `exportSpeckit` to `src/spec-service.js` per [contracts/service-methods.md](contracts/service-methods.md): load approved requirements and related approved items, check all IDs first, compute folders, apply the hash and overwrite rule, write with `persistAtomically`, append one audit record. Tests (temp copy of the membership fixture):
  - `export writes one folder per approved requirement`
  - `export twice reports unchanged and writes nothing`
  - `export skips a hand-edited file and reports skipped-edited`
  - `export with force overwrites a hand-edited file`
  - `export of a proposed id fails with VALIDATION_FAILED and writes nothing`
  - `export of an unknown id fails with NOT_FOUND`
  - `export with out outside root fails with PATH_OUTSIDE_ROOT`
  - `export dryRun returns writes and changes no file`
  - `export reuses the folder of an earlier export of the same id`
- [x] T006 [US2] Add `importSpeckit`. Create items through the service's normal create path so each gets an audit record. Tests:
  - `import creates proposed imported items with confidence 0.6`
  - `import attaches evidence of kind doc with path and line range`
  - `import puts scenarios into acceptanceCriteria when the file has one FR`
  - `import creates a TEST item per story when the file has several FRs`
  - `import creates a CLAR item and a proposed derived-from link`
  - `import twice reports unchanged and writes nothing`
  - `import of a changed FR opens a change set instead of a new item`
  - `import of an exported file maps FR-001 back to the original id`
  - `import skips a file with no FR lines with reason no-functional-requirements`
  - `import skips a file over 1000000 bytes with reason file-too-large`
  - `import by an agent without propose permission fails with PERMISSION_DENIED`
- [x] T007 [US1] [US2] Round trip test in `test/speckit-bridge.test.js`: `export then import into an empty store gives the same statements` (SC-003) and `export then import into the same store creates nothing` (SC-002).

## Phase 4: Agent files (US3)

- [x] T008 [P] [US3] In `src/agent-files.js` implement `AGENT_POLICY`, `renderAgentSection`, `mergeAgentSection` per [contracts/agent-policy.md](contracts/agent-policy.md). Tests in `test/agent-files.test.js`:
  - `render agents target contains the MCP JSON config`
  - `render claude target contains the claude mcp add command`
  - `render throws INTERNAL when a needed tool name is not registered`
  - `merge creates the section in an empty file`
  - `merge appends after one blank line when there are no markers`
  - `merge replaces only the text between markers`
  - `merge keeps CRLF line endings`
  - `merge keeps a leading BOM`
  - `merge rejects unbalanced markers`
  - `merge rejects duplicate markers`
- [x] T009 [US3] Add `generateAgentFiles` to the service. Tests:
  - `generate writes AGENTS.md and CLAUDE.md`
  - `generate three times leaves text outside markers byte-identical` (SC-004)
  - `generate second run reports unchanged`
  - `generate without an initialized store fails with STORE_NOT_INITIALIZED` (D-32; see Analysis A3)
  - `generate rejects an unknown target with VALIDATION_FAILED`
- [x] T010 [US3] Test `every MCP tool name in the generated text exists in listToolNames()` (FR-015).

## Phase 5: Adapters and docs

- [x] T011 Add `export`, `import`, `agents generate` to `src/cli.js`. Tests in `test/cli-speckit.test.js`: `cli export --json prints entries`, `cli import with unknown source exits 2`, `cli agents generate --target claude writes only CLAUDE.md`.
- [x] T012 Add `POST /api/export/speckit`, `POST /api/import/speckit`, `POST /api/agents/generate` to `src/http-server.js`. Test `http import returns result writes auditRecord` in `test/http-server.test.js`.
- [x] T013 Update `docs/user-guide.md` with the two new sections, including the lossy list from the mapping contract.

## Phase 6: Converge

- [x] T014 Run `npm test`. Run export and import on a temp copy of the membership fixture by hand and read one exported `spec.md`. Tick the checklist and update the Status line.
