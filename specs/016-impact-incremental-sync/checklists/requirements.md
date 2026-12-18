# Specification Quality Checklist: Impact analysis and incremental sync

**Purpose**: Check the spec is complete and consistent before implementation
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] The three input forms and their errors are exact
- [x] Traversal statuses, depth and node limit are stated
- [x] Impact report, trace result and scan cache are given as JSON
- [x] The incremental steps say when a file is read, hashed or parsed
- [x] `detectDrift` reuse and `buildCodeGraph` compatibility are stated
- [x] The scan cap moves to `settings.scan.maxFiles` with default 10,000 and a `truncated` flag
- [x] Each task names its tests

## Analysis

- [x] `impact` is read-only; a test checks no file changes
- [x] Cached and full scans give the same revision and the same verification result
- [x] `src/path-guard.js` is reused from spec 009 task T003, not created here
- [x] Owner approved impact recall ≥ 0.80 and precision ≥ 0.70 (D-26, 2026-11-27)
- [x] Spec 009 confirms the changeset `targets` field and open statuses. *Closed 2026-12-18: spec 009 has no `targets` field and no `in-review` status. Resolution A2 in [tasks.md](../tasks.md) takes targets from operations and lists only `open` changesets (`src/impact.js`).*
- [ ] Spec 019 confirms the labelled-set format and the 10k bench fixture
