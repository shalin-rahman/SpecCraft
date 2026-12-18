# Implementation Plan: Suggested code in context packages

**Branch**: `024-context-suggested-code` | **Date**: 2026-12-18 | **Spec**: [spec.md](spec.md)

## Summary

Extract spec 014's candidate rule into an exported helper, call it from the context compiler for requirements without an approved implementation link, and add a low-weight `suggested` section to the package.

## Technical Context

**Language/Version**: JavaScript ESM, Node.js 22+
**Dependencies**: none new
**Verification**: `npm test`; `npm run bench:quality -- --set context-relevance`

## Steps

1. `src/spec-vs-code.js`: export `suggestImplementation({ title, proposed, symbols })` and `implementationEnd(link, requirementId)`, which returns `[{ code, source: "proposed-link" | "title-match", link?, score }]`, at most `CANDIDATE_LIMIT`. `candidatesOf` calls it and keeps its output shape (`{ link, code }` and `{ code, score }`).
2. `src/spec-service.js`, `buildContext`: pass `exportedSymbols` from `codeFacts` (the same list `compareNow` uses) to `compileContextPackage` as `symbols`.
3. `src/context-compiler.js`:
   - `SECTION_ORDER` gets `suggested` between `code` and `tests`.
   - In `compileContextPackage`, when the target is a requirement and no approved `implemented-in` link leaves it, call `suggestImplementation` and add ranked entries with `section: "suggested"`, `suggested: true`, score `round4(0.3 * score)`, text from `renderCode` with a note line naming the source.
   - Each suggested block ends with `Suggested code, not approved: <source>.` (FR-004). `sections.suggested` is present only when not empty.
4. Tests in `test/context-compiler.test.js`: the four User Story 1 scenarios. In `test/spec-vs-code.test.js`: `sync candidates and context suggestions agree`.
5. Docs: spec 015 data model (manifest `section` values, optional `suggested`), `docs/user-guide.md` context section.

## Risks

- False inclusion rises when title matching picks the wrong symbol ("No renewal of reserved books" → `reserveBook`). The gate measures it (≤ 0.15).
- The heading and field make the status visible to an agent, but an agent may still treat suggested code as fact. The rendered note says the link is unapproved.
