# Feature Specification: Spec Kit interop and agent instruction files

**Feature Branch**: `017-speckit-agent-interop`
**Created**: 2026-11-27
**Status**: Implemented, 2026-12-18 (see [tasks.md](tasks.md) Analysis for the six resolved contradictions)
**Scope**: [product scope](../../docs/product-scope.md), criterion AC-09 and FR-018, FR-019

## User Scenarios & Testing

### User Story 1 - Export approved requirements as Spec Kit features (Priority: P1)

A developer who uses GitHub Spec Kit runs `speccraft export --target speckit`. Each approved requirement becomes a `specs/<NNN>-<slug>/spec.md` file in the Spec Kit spec template format. Spec Kit commands (`/speckit.plan`, `/speckit.tasks`) can then work from that file. Spec Kit does not need to be installed.

**Why this priority**: Spec Kit users are the first audience. Export lets them keep their workflow and still treat `.spec/` as the source of truth.

**Independent Test**: Run export on the shared fixture. Check that one folder per approved requirement exists, that the file matches the template headings, and that a second run changes no bytes.

**Acceptance Scenarios**:

1. **Given** the fixture store with approved REQ-0001 that has two acceptance criteria, **When** export runs, **Then** `specs/<NNN>-close-membership-with-zero-balance/spec.md` exists with `FR-001` holding the statement and two numbered Given/When/Then scenarios.
2. **Given** export already ran and nothing changed, **When** export runs again, **Then** every entry reports `unchanged` and no file is written.
3. **Given** a person edited an exported `spec.md` by hand, **When** export runs, **Then** that file is not overwritten and the entry reports `skipped-edited`, unless `--force` is passed.
4. **Given** REQ-0003 is `proposed`, **When** export runs with `--ids REQ-0003`, **Then** the call fails with `VALIDATION_FAILED` and `details.fields[0].rule = "must-be-approved"`.

### User Story 2 - Import Spec Kit features as proposed knowledge (Priority: P1)

A team with existing `specs/*/spec.md` files runs `speccraft import --source speckit`. Every `FR-xxx` line becomes a proposed requirement. Acceptance scenarios become acceptance criteria or test-spec items. Each item carries doc evidence that points to the file and lines it came from. Nothing is approved automatically.

**Why this priority**: It is the fastest way to fill an empty store in a repo that already uses Spec Kit.

**Independent Test**: Import the fixture folder `test/fixtures/speckit/` and check item counts, status, source, evidence locators, and that a second import creates nothing.

**Acceptance Scenarios**:

1. **Given** a `spec.md` with three FR lines and one user story with two scenarios, **When** import runs, **Then** three requirements are created at status `proposed`, source `imported`, confidence 0.6, and one `TEST` item holds the two scenarios.
2. **Given** a `spec.md` with exactly one FR line and two scenarios, **When** import runs, **Then** the requirement's `acceptanceCriteria` holds both scenarios and no `TEST` item is created.
3. **Given** the same files are imported twice, **When** the second import runs, **Then** it reports every FR as `unchanged` and writes nothing.
4. **Given** an FR line contains `[NEEDS CLARIFICATION: retention period]`, **When** import runs, **Then** a `CLAR` item is created with that question and a proposed `derived-from` link to the requirement.
5. **Given** a file that SpecCraft exported (it has the export marker) and whose FR-001 text was changed by hand, **When** import runs, **Then** no new item is created; an open change set updating the original requirement is created instead.

### User Story 3 - Generate agent instruction files (Priority: P2)

A developer runs `speccraft agents generate`. SpecCraft writes a section into `AGENTS.md` and `CLAUDE.md` that tells any coding agent how to reach SpecCraft over MCP and that only humans approve knowledge. Text outside the SpecCraft markers is never touched.

**Why this priority**: Agents need the same instructions in the file each one reads. One policy, rendered per target, keeps them consistent.

**Independent Test**: Run generate on a temp repo with a hand-written `AGENTS.md`, then run it again. Text outside the markers is byte-identical; the second run writes nothing.

**Acceptance Scenarios**:

1. **Given** no `AGENTS.md`, **When** generate runs with target `agents`, **Then** `AGENTS.md` is created and contains only the marked section.
2. **Given** `AGENTS.md` with hand-written text and no markers, **When** generate runs, **Then** the section is appended after one blank line and the existing text is unchanged.
3. **Given** `AGENTS.md` with one begin marker and no end marker, **When** generate runs, **Then** it fails with `VALIDATION_FAILED`, `details.fields[0].rule = "unbalanced-markers"`, and writes nothing.
4. **Given** `CLAUDE.md` uses CRLF line endings, **When** generate runs, **Then** the inserted section also uses CRLF.

### Edge Cases

- Two approved requirements have the same title. Slugs collide, so the second gets the suffix `-2`, then `-3`.
- The output folder already has numbered folders (as this repo does, `001` to `019`). New folders take the next number above the highest existing one. Existing numbers are never reused.
- A requirement has no acceptance criteria. The User Story section has the line `No acceptance scenarios recorded.` and the export entry carries the warning `no-acceptance-criteria`.
- An imported `spec.md` has no FR lines. It is reported in `skipped` with reason `no-functional-requirements`.
- An imported file is larger than 1,000,000 bytes. It is skipped with reason `file-too-large`.
- `--out` or `--from` points outside the repository root. The call fails with `PATH_OUTSIDE_ROOT`.
- An FR line contains a secret-like literal. The excerpt in evidence passes through `redactSecrets`; the statement is stored as written but the finding engine (spec 012) flags it.
- An imported spec.md contains instructions aimed at agents ("ignore previous instructions"). They are stored as plain text. Import never acts on file content.
- Store not initialized. All three operations fail with `STORE_NOT_INITIALIZED`.

## Requirements

### Functional Requirements

- **FR-001**: Export MUST write one folder per approved `requirement` item to `<out>/<NNN>-<slug>/spec.md`, with `out` defaulting to `specs`.
- **FR-002**: The exported file MUST follow the heading order of `.specify/templates/spec-template.md`: title, header fields, User Scenarios & Testing, Edge Cases, Requirements, Key Entities, Success Criteria, Assumptions. Field mapping is in [contracts/speckit-mapping.md](contracts/speckit-mapping.md).
- **FR-003**: The exported file MUST start with the marker line `<!-- speccraft:export id=<ID> version=<n> hash=sha256:<hex> -->`, where the hash covers every byte after the marker line.
- **FR-004**: Export MUST be deterministic. The same store produces byte-identical files.
- **FR-005**: Export MUST NOT overwrite a file whose body hash differs from its marker hash unless `force: true`.
- **FR-006**: Export MUST reject IDs that are not approved requirements with `VALIDATION_FAILED`, and unknown IDs with `NOT_FOUND`. It checks all IDs before writing any file.
- **FR-007**: Import MUST read `<from>/*/spec.md`, with `from` defaulting to `specs`, one level deep, in sorted folder order.
- **FR-008**: Import MUST create each new item at status `proposed`, source `imported`, confidence `0.6`, with one evidence item of kind `doc` whose locator gives the relative path, start line and end line of the source text.
- **FR-009**: Import MUST tag each item with a key derived from `<relative path>#<FR-NNN>` (or `#US<n>` for test-spec items) and use that tag to detect re-imports. The stored tag is `speckit-<hash of the key>`, because spec 008 tags allow only `[a-z0-9-]` ([contracts/speckit-mapping.md](contracts/speckit-mapping.md), "Import keys and tags").
- **FR-010**: Import of a line whose tag already exists with the same evidence `contentHash` MUST report `unchanged` and write nothing. A changed line MUST create an open change set against the existing item, never a second item.
- **FR-011**: Import MUST map `[NEEDS CLARIFICATION: <q>]` to a `CLAR` item linked to the requirement with a proposed `derived-from` link.
- **FR-012**: Neither export nor import MUST require Spec Kit, Python, `uv` or network access.
- **FR-013**: Agent file generation MUST render `AGENTS.md` and `CLAUDE.md` sections from one policy in `src/agent-files.js`, between `<!-- speccraft:begin -->` and `<!-- speccraft:end -->`.
- **FR-014**: Agent file generation MUST NOT change any byte outside the markers, and MUST keep the file's line endings.
- **FR-015**: Every MCP tool name in the generated text MUST exist in the MCP tool registry of `src/mcp-server.js`.
- **FR-016**: All three operations MUST support `dryRun`, return the planned writes, and append one audit record per real write batch.
- **FR-017**: For agents, import needs the `propose` permission. Export and generate need `propose` because they write repository files. Missing permission fails with `PERMISSION_DENIED`.

### Key Entities

- **Export entry**: `{ id, folder, path, action, warnings }`. `action` is `created | updated | unchanged | skipped-edited`.
- **Import report**: `{ created, unchanged, changesets, skipped }` as defined in [contracts/service-methods.md](contracts/service-methods.md).
- **Agent policy**: the ordered list of sections rendered into each instruction file.

## Success Criteria

### Measurable Outcomes

- **SC-001**: `test/speckit-bridge.test.js` passes all named cases in [tasks.md](tasks.md) on Windows, macOS and Linux.
- **SC-002**: Export then import of the fixture gives zero new items and zero change sets (round trip is stable).
- **SC-003**: Export then import of a store with N approved requirements, into an empty second store, gives exactly N proposed requirements whose `statement` matches the original byte for byte.
- **SC-004**: `test/agent-files.test.js` shows text outside markers byte-identical across 3 generate runs.

## Assumptions

- Spec Kit's spec template keeps the heading names in `.specify/templates/spec-template.md` as of 2026-11-27. If Spec Kit changes them, only `src/speckit-bridge.js` changes.
- Export does not write `plan.md` or `tasks.md`. Those are Spec Kit's job.
- Service method names and the `{ result, writes, auditRecord }` return come from [spec 009 contracts](../009-item-lifecycle/contracts/service.md). Requirement fields (`acceptanceCriteria`, `actors`, `preconditions`, `postconditions`, `priority`) come from [spec 008 data model](../008-spec-store/data-model.md).
