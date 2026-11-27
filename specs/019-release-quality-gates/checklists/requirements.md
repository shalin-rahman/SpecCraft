# Specification Quality Checklist: Release packaging and quality gates

**Purpose**: Check that packaging, CI, benchmarks and quality scoring are specified well enough to build without exploring the code.
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] package.json fields, scripts and the test runner are exact.
- [x] Each CI job has its OS, Node version, steps and failure rule.
- [x] Every §8 target maps to a measured metric with a threshold.
- [x] Labelled set schema, keys, minimum sizes and scoring formulas are exact.
- [x] Existing `src/benchmark.js` exports are kept and reused.
- [x] Only humans mark labelled sets reviewed.

## Analysis

- [x] Owner chose Node `>=22` with CI on 22 and 24 (D-25, 2026-11-27).
- [x] Owner chose `speccraft`; fall back to `spec-craft` with bin `speccraft` if npm refuses the name at first publish (D-28).
- [x] Spec 012 confirms finding category IDs used in label keys (data model §3).
- [x] Specs 012 to 016 confirm the method names used in `benchmarks/adapters.js` (009 contract §9, methods owned by later specs).
- [x] Spec 011 confirms MCP tool names `spec-requirement-get` and `spec-search` used by the MCP p95 benchmark (011 MCP tools contract, tools 2 and 3).
- [x] Specs 014, 015 and 016 write their labelled sets in this spec's format (data model, "Labelled set file").
- [x] The impact gate (D-26) has a scenario (US3 scenario 3) and a scoring test (tasks T016).
