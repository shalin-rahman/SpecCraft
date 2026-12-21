# Feature Specification: Context builds without a full rescan

**Feature Branch**: `029-context-build-cache`
**Created**: 2026-12-18
**Status**: Planned 2026-12-21 (D-59); see [plan.md](plan.md) and [tasks.md](tasks.md)
**Scope**: the `contextMs` gate (D-44, product scope §8: context build < 2 s) in [spec 019](../019-release-quality-gates/data-model.md); `buildContext` from [spec 015](../015-context-compiler/spec.md)

## Why

On the 10k-file benchmark fixture (2026-12-18), the p95 of 50 context builds was 10,999 ms, the slowest 11,253 ms, against a 2,000 ms target. Every other 10k gate passed. Timed alone on the same fixture, the first build took about 14 s and later ones 1.5 to 1.7 s.

`buildContext` calls `codeFacts(project)` (`src/spec-service.js`), which runs `incrementalScan` over the whole repository on every call: it walks every directory and stats every file, even when nothing changed, then builds the full code graph. A context package only needs the code nodes it reaches through links, usually a handful of files.

## User Scenarios & Testing

### User Story 1 - An agent asks for context repeatedly (Priority: P1)

An agent served by `speccraft mcp` calls `spec-context-build` many times while it works on a 10k-file repository. Each call returns within 2 s, and the package is the same as today's for the same store and files.

## Requirements

- **FR-001**: When no source file changed since the last scan, apart from files the package uses, the manifest and rendered text are byte-identical to today's full-scan package (AC-08 determinism). Narrowed 2026-12-21 by D-59: a changed file the package does not use is not seen until the next scan or sync.
- **FR-002**: `buildContext` no longer walks the whole repository. It uses the last scan's code graph from `.spec/.cache/scan.json` and checks only the files it reaches (size, modification time, then hash), rescanning those that changed.
- **FR-003**: Without a scan cache, behavior is today's: one full scan.
- **FR-004**: Long-running servers (`serve`, `mcp`) may keep the parsed scan cache in memory while its file is unchanged, as spec 020 does for store reads.

## Success Criteria

- **SC-001**: `npm run bench` on the 10k fixture reports `contextMs` (p95) under 2,000 ms.
- **SC-002**: The context-relevance labelled set scores the same as before the change.
