# Specification Quality Checklist: Token-budgeted context compiler

**Purpose**: Check the spec is complete and consistent before implementation
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Traversal call, depth and node limit are exact
- [x] Every weight is a named constant with a value
- [x] Mandatory sections and the `BUDGET_TOO_SMALL` details are defined
- [x] Manifest shape is given as JSON with no timestamps
- [x] Dropped reasons are a closed list
- [x] Untrusted-content marking and redaction apply to every code excerpt
- [x] Migration of `compileContext` and `compileRepositoryContext` is stated
- [x] Each task names its tests

## Analysis

- [x] `estimatedTokens` ≤ usable budget < budget, so AC-08 holds by construction
- [x] Open conflicts are collected outside the approved-only traversal
- [x] `src/path-guard.js` ownership: spec 009 task T003 creates it; this spec reuses it
- [x] `src/token-estimate.js` ownership: this spec, task T002
- [ ] Spec 019 confirms the labelled-set file format
- [ ] Weights reviewed after the first relevance run; changes dated in plan.md
