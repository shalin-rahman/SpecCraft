# Spec Kit mapping

How one requirement item maps to and from a Spec Kit `spec.md`. Section names follow `.specify/templates/spec-template.md`.

## Export: item → spec.md

Inputs: the requirement item, its approved links (from link files), and the approved items those links point to.

| spec.md part | Source | Rule |
| --- | --- | --- |
| Line 1 | marker | `<!-- speccraft:export id=REQ-0001 version=3 hash=sha256:<hex> -->` |
| `# Feature Specification: <title>` | `title` | as stored |
| `**Feature Branch**: \`<NNN>-<slug>\`` | folder name | |
| `**Created**: <date>` | `createdAt` | date part only, `YYYY-MM-DD` |
| `**Status**: Approved` | fixed | export only takes approved items |
| `**Input**: SpecCraft <ID> version <n>` | `id`, `version` | |
| `### User Story 1 - <title> (Priority: P<x>)` | `title`, `priority` | critical → P1, high → P1, medium → P2, low → P3 |
| Story body | `statement` | |
| `**Actors**: a, b` | `actors` | omitted if empty |
| `**Acceptance Scenarios**:` list | `acceptanceCriteria[]` | `1. **Given** <given>, **When** <when>, **Then** <then>` in array order |
| `### Edge Cases` | linked `rule` items via `constrained-by` or `governed-by` | one bullet per rule: `- <statement> (<RULE-ID>)`. If none: `- None recorded.` |
| `### Functional Requirements` | `statement`, then linked approved requirements via `requires` | `- **FR-001**: <statement>`; each linked one `- **FR-00n**: <statement> (<REQ-ID>)` sorted by ID |
| `### Key Entities` | linked `entity` items | `- **<title>**: <statement> (<ENT-ID>)`. Section omitted if none |
| `### Measurable Outcomes` | `postconditions[]` | `- **SC-00n**: <postcondition>`. If none: `- **SC-001**: All acceptance scenarios pass.` |
| `## Assumptions` | `preconditions[]` | one bullet each. If none: `- None recorded.` |

Text values are written as stored. Line breaks inside a value become a single space. Output uses `\n` and ends with one newline.

### Folder naming

- `slug`: lowercase the title, replace each run of characters outside `[a-z0-9]` with `-`, trim `-` from both ends, cut to 40 characters, trim a trailing `-`. Empty slug becomes `requirement`.
- `NNN`: if a folder under `out` already has a marker for this ID, reuse that folder. Otherwise take the highest existing three-digit folder prefix in `out`, add one, zero-pad to 3. Items are numbered in ID order within one run.
- Slug collision inside one run or with an existing folder of a different ID: add `-2`, `-3`.

### Hash and overwrite rule

1. Render the body (everything after line 1).
2. `hash = sha256(body)`.
3. If the target file exists: read its marker. If the marker hash ≠ sha256 of its current body (CRLF read as LF, so a Git checkout with `core.autocrlf` is not an edit), the file was hand-edited. Report `skipped-edited` unless `force`.
4. If the existing body equals the new body, report `unchanged`.
5. Otherwise write and report `updated` (or `created`).

## Import: spec.md → items

Parsing works line by line. Line numbers are 1-based.

| Pattern (regex, multiline) | Creates |
| --- | --- |
| `^# Feature Specification:\s*(.+)$` | feature title (returned by the parser; not stored, see Analysis A1) |
| `^- \*\*(FR-\d{3})\*\*:\s*(.+)$` | one `requirement` with `kind: "functional"`. `statement` = group 2 with any `[NEEDS CLARIFICATION: …]` removed and spaces collapsed. `title` = first 80 characters of the statement cut at the last space, no trailing punctuation |
| `\[NEEDS CLARIFICATION:\s*([^\]]+)\]` inside an FR line | one `clarification` with `question` = group 1, and a proposed link `CLAR -derived-from-> REQ` |
| `^### User Story (\d+) - (.+?) \(Priority: P(\d)\)$` | starts story `n`; priority P1 → high, P2 → medium, P3+ → low, applied to every FR in the file |
| `^\s*\d+\.\s*\*\*Given\*\*\s*(.+?),\s*\*\*When\*\*\s*(.+?),\s*\*\*Then\*\*\s*(.+)$` | one scenario `{ id: "AC-<story>-<n>", given, when, then }` in the current story. The parser keeps that ID; the stored item renumbers it `AC-<n>` (requirement) or `SC-<n>` (test-spec), the patterns spec 008 allows |

Placement of scenarios:

- File has exactly one FR: all scenarios go into that requirement's `acceptanceCriteria`.
- File has more than one FR: each story with scenarios becomes one `test-spec` item, `title` and `statement` = story title, `level: "e2e"`, `scenarios` = the criteria. No links are created (lossy, see below). Files with an export marker get no test-spec items; edit those scenarios in SpecCraft.

### Import keys and tags (Analysis A1, 2026-12-18)

Spec 008 allows tags matching `^[a-z0-9][a-z0-9-]{0,39}$`, so `speckit:<path>#FR-NNN` cannot be stored. Each imported item gets the tag `speckit` and the tag `speckit-<first 24 hex of sha256(key)>`, where `key` is:

- `ref:<ID>` for an FR that names an ID (FR-001 of a marked file, or a `(REQ-NNNN)` suffix) when that ID is not in the store, for example when importing an export into a second store. A requirement repeated across exported files is then created once (SC-003).
- `<relative path>#FR-NNN` for any other FR line.
- `<relative path>#US<n>` for a test-spec item.

An FR is `unchanged` when the item it maps to has the same statement (spaces collapsed) or its first evidence has the same `contentHash`.

Evidence for each item: kind `doc`, `locator { path, startLine, endLine }`, `excerpt` = the source lines redacted and cut to 500 characters, `contentHash` = `sha256:` + hex of the source lines joined by `\n`.

### Files exported by SpecCraft

If line 1 is an export marker with `id=<ID>`:

- FR-001 maps back to `<ID>`, not to a new item. If its statement equals the stored statement, report `unchanged`. If it differs, open a change set with `createChangeset({ title: "Import <path>", rationale: "Imported from <path>", operations: [{ op: "update", target: <ID>, baseVersion: <stored version>, patch: { statement } }] })` (spec 009 contract, `createChangeset`). Open: the title text.
- FR lines with a `(<REQ-ID>)` suffix map back to that ID the same way.
- Edge Cases, Key Entities, Success Criteria and Assumptions are not read back. Edit those in SpecCraft.

## What is lossy

| Lost on export | Why |
| --- | --- |
| `source`, `confidence`, `reviews`, `history`, evidence records | Spec Kit has no place for them. The marker keeps the ID and version so nothing is orphaned |
| `kind` (functional, non-functional …) | No field in the template |
| Links other than `requires`, `constrained-by`, `governed-by` and entity links | No section for them |

| Lost on import of non-SpecCraft files | Why |
| --- | --- |
| Which scenarios test which FR when a file has several FRs | Spec Kit ties scenarios to stories, not FRs. Reviewers link `TEST` items by hand |
| Success Criteria, Assumptions, Key Entities, Edge Cases | Free prose; no reliable structure. They stay in the doc evidence excerpt only when inside an FR's line range, so in practice they are not imported |
| `plan.md`, `tasks.md`, `checklists/` | Out of scope |
