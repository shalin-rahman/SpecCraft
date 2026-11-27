# Tasks: Spec Kit interop and agent instruction files

**Input**: [spec.md](spec.md), [plan.md](plan.md), [contracts/](contracts/)
**Format**: `[ID] [P?] [Story] Description`. `[P]` can run in parallel with other `[P]` tasks in the same phase.
**Prerequisite**: specs 008, 009 and 010 implemented; spec 011 router and MCP registry implemented for T011 and T012.

## Phase 1: Fixtures

- [ ] T001 [P] Create `test/fixtures/speckit/001-close-membership/spec.md`, `002-member-transactions/spec.md` and `003-empty/spec.md` as listed in plan.md. Use the template headings from `.specify/templates/spec-template.md`.

## Phase 2: Pure bridge (US1, US2)

- [ ] T002 [P] [US1] In `src/speckit-bridge.js` implement `slugify`, `nextFolderNumber`, `readExportMarker`. Tests in `test/speckit-bridge.test.js`:
  - `slugify lowercases and joins with hyphens` ("Close Membership: Zero Balance!" → `close-membership-zero-balance`)
  - `slugify cuts to 40 characters without trailing hyphen`
  - `slugify returns requirement for empty input`
  - `nextFolderNumber returns 001 for an empty folder`
  - `nextFolderNumber returns one above the highest prefix` (`["001-a","019-b","notes"]` → `020`)
  - `readExportMarker returns null for files without a marker`
- [ ] T003 [US1] Implement `renderSpeckitSpec(item, related, { folder })` per [contracts/speckit-mapping.md](contracts/speckit-mapping.md). Tests:
  - `render follows template heading order`
  - `render maps priority critical and high to P1, medium to P2, low to P3`
  - `render writes one numbered scenario per acceptance criterion`
  - `render writes a placeholder line when there are no acceptance criteria`
  - `render lists linked rules under Edge Cases with their IDs`
  - `render is byte-identical across two calls`
  - `marker hash equals sha256 of the body`
- [ ] T004 [US2] Implement `parseSpeckitSpec(text, { path })`. Tests:
  - `parse reads FR lines with line numbers`
  - `parse reads Given When Then scenarios per user story`
  - `parse maps P1 to high and P3 to low`
  - `parse extracts NEEDS CLARIFICATION and removes it from the statement`
  - `parse reads REQ suffixes on FR lines as refId`
  - `parse of render output returns the original statement and criteria` (round trip on pure functions)
  - `parse handles CRLF input`

## Phase 3: Service methods (US1, US2)

- [ ] T005 [US1] Add `exportSpeckit` to `src/spec-service.js` per [contracts/service-methods.md](contracts/service-methods.md): load approved requirements and related approved items, check all IDs first, compute folders, apply the hash and overwrite rule, write with `persistAtomically`, append one audit record. Tests (temp copy of the membership fixture):
  - `export writes one folder per approved requirement`
  - `export twice reports unchanged and writes nothing`
  - `export skips a hand-edited file and reports skipped-edited`
  - `export with force overwrites a hand-edited file`
  - `export of a proposed id fails with VALIDATION_FAILED and writes nothing`
  - `export of an unknown id fails with NOT_FOUND`
  - `export with out outside root fails with PATH_OUTSIDE_ROOT`
  - `export dryRun returns writes and changes no file`
  - `export reuses the folder of an earlier export of the same id`
- [ ] T006 [US2] Add `importSpeckit`. Create items through the service's normal create path so each gets an audit record. Tests:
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
- [ ] T007 [US1] [US2] Round trip test in `test/speckit-bridge.test.js`: `export then import into an empty store gives the same statements` (SC-003) and `export then import into the same store creates nothing` (SC-002).

## Phase 4: Agent files (US3)

- [ ] T008 [P] [US3] In `src/agent-files.js` implement `AGENT_POLICY`, `renderAgentSection`, `mergeAgentSection` per [contracts/agent-policy.md](contracts/agent-policy.md). Tests in `test/agent-files.test.js`:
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
- [ ] T009 [US3] Add `generateAgentFiles` to the service. Tests:
  - `generate writes AGENTS.md and CLAUDE.md`
  - `generate three times leaves text outside markers byte-identical` (SC-004)
  - `generate second run reports unchanged`
  - `generate works without an initialized store`
  - `generate rejects an unknown target with VALIDATION_FAILED`
- [ ] T010 [US3] Test `every MCP tool name in the generated text exists in listToolNames()` (FR-015).

## Phase 5: Adapters and docs

- [ ] T011 Add `export`, `import`, `agents generate` to `src/cli.js`. Tests in `test/cli-speckit.test.js`: `cli export --json prints entries`, `cli import with unknown source exits 2`, `cli agents generate --target claude writes only CLAUDE.md`.
- [ ] T012 Add `POST /api/export/speckit`, `POST /api/import/speckit`, `POST /api/agents/generate` to `src/http-server.js`. Test `http import returns result writes auditRecord` in `test/http-server.test.js`.
- [ ] T013 Update `docs/user-guide.md` with the two new sections, including the lossy list from the mapping contract.

## Phase 6: Converge

- [ ] T014 Run `npm test`. Run export and import on a temp copy of the membership fixture by hand and read one exported `spec.md`. Tick the checklist and update the Status line.
