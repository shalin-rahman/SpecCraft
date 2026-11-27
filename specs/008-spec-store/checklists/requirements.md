# Specification Quality Checklist: `.spec/` store

**Purpose**: Check that the store spec is complete enough to implement without exploring the code, and that it matches the product scope.  
**Created**: 2026-11-27  
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Every stored shape (12 item types, link, change set, audit record, `project.json`, `agents.json`) has field rules in [data-model.md](../data-model.md).
- [x] Every validation failure has a rule name from the fixed list.
- [x] Every store method has a signature, behavior and error codes in [plan.md](../plan.md).
- [x] Error codes and exit codes match product scope §6.8, the shared error table.
- [x] Reused code is named with its file: `persistAtomically`, `FileJobQueue`, `DurableAuditLog`, `KNOWLEDGE_RELATIONSHIP_TYPES`.
- [x] Each task names its test file, test name and assertion.
- [x] The shared fixture (task T001) is spelled out file by file.
- [ ] Implementation done and `npm test` passes.

## Analysis

- [x] AC-01, AC-02, AC-10 (store part) and AC-14 each map to a named test.
- [x] Existing modules (`spec-model.js`, `knowledge-graph.js`, `file-stores.js`) stay unchanged.
- [x] No new npm dependency.
- [x] Lock file matches product scope §6.1 (store layout): `.spec/.lock`, through the new `FileJobQueue` `lockPath` option. Plan decision 2, decided 2026-11-27.
- [x] Deviation recorded: audit `createdAt` uses the wall clock, not the injected clock. Plan decision 3 gives the reason.
- [x] Cross-file checks (evidence exists, link endpoints exist, API method+path unique) are left to the service in spec 009.
