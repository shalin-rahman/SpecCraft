# Feature Specification: Suggested code in context packages

**Feature Branch**: `024-context-suggested-code`
**Created**: 2026-12-18
**Status**: Built 2026-12-18
**Scope**: decision D-40 in [product scope](../../docs/product-scope.md); the context compiler of [spec 015](../015-context-compiler/spec.md); candidate suggestions of [spec 014](../014-spec-vs-code/spec.md); the context relevance gate in [spec 019](../019-release-quality-gates/data-model.md)

## Why

The first quality run (2026-12-18) measured context relevance 0.78 against the 0.80 target. Most of the missed must-include entries are code for requirements with no approved implementation link: `payFine` for "Pay a fine", `registerMember` for "Register a member", `reserveBook`, `overdue_notice`. The compiler follows approved links only, so an agent asked to work on such a requirement gets no code at all.

`sync` already suggests code for these requirements (spec 014 data model, candidates: proposed implementation links, then up to 3 exported symbols whose names share at least 0.6 of the title's words). The context package does not use those suggestions.

## User Scenarios & Testing

### User Story 1 - An agent gets likely code, clearly marked (Priority: P1)

An agent asks for context on REQ-0005 "Pay a fine", which has no approved implementation link. The package includes `src/fines.js#payFine` in a `suggested` section, with a line saying it is suggested, not approved, and why.

**Independent Test**: `buildContext({ target: "REQ-0005", budget: 4000 })` on the library fixture includes `code:src/fines.js#payFine` with `section: "suggested"`.

**Acceptance Scenarios**:

1. **Given** a requirement with no approved `implemented-in` link and an exported symbol whose name matches its title, **When** context is built, **Then** `included` has that symbol with `section: "suggested"` and `suggested: true`, and its block in `rendered` has the line `Suggested code, not approved: <source>.`
2. **Given** a requirement with an approved implementation link, **When** context is built, **Then** there is no suggested section (approved code is used as today).
3. **Given** a tight budget, **When** suggested code does not fit, **Then** it is listed in `dropped` with the reason `over-budget`, and the mandatory sections are kept.
4. **Given** the same store and code, **When** context is built twice, **Then** the packages are byte-identical (spec 015 determinism holds).

### User Story 2 - Approved knowledge stays separate (Priority: P1)

Nothing in the suggested section is presented as approved. The manifest section, the `suggested` field and the rendered text all say "suggested".

## Requirements

- **FR-001**: For a target of type `requirement` with no approved `implemented-in` link, the compiler adds up to 3 suggested code entries: the requirement's proposed implementation links first, then the symbols spec 014's candidate rule picks.
- **FR-002**: One function computes the suggestions for both `sync` and context, so the two always agree. It moves out of `candidatesOf` in `src/spec-vs-code.js` into an exported helper.
- **FR-003**: Suggested entries have `section: "suggested"`, `suggested: true` in the manifest, and a score of 0.3 × the candidate score (proposed links count as 1). The section comes after `code` and before `tests` in the rendered order.
- **FR-004**: Each suggested block carries the line `Suggested code, not approved: <source>.`, where the source is `proposed link LINK-nnnn` or `title words match (score 0.67)`. The package has no per-section headings today, so the line goes in each block, where the token count includes it. (Analyze, 2026-12-18: the first draft asked for a `##` section heading, which the renderer has nowhere to put.)
- **FR-005**: Selection within the budget is unchanged (spec 015): mandatory sections first, then ranked entries by score. Suggested entries are never mandatory.
- **FR-006**: The MCP tool `spec-context-build`, CLI `context` and HTTP route return the new section with no other change. The manifest `schemaVersion` stays 1; `suggested` is an added optional field on `included` entries, and `sections.suggested` appears only when it is not empty, so existing packages are unchanged.

## Success Criteria

- **SC-001**: `npm run bench:quality -- --set context-relevance` reports relevance ≥ 0.80 and false inclusion ≤ 0.15 on the draft set.
- **SC-002**: `npm test` passes, with tests for the four scenarios of User Story 1 and a test that `sync` candidates and context suggestions agree.

## Out of scope

- Better matching than title words (for example statement words or embeddings). The labelled sets show where title matching fails ("Fine cap per loan", "No renewal of reserved books").
- Suggested tests.
