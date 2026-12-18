# Specification Quality Checklist: Spec Kit interop and agent instruction files

**Purpose**: Check that export, import and agent file generation are specified well enough to build without exploring the code.
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Every story has an independent test and Given/When/Then scenarios.
- [x] Export field mapping and folder naming are exact.
- [x] Import regexes, placement rules and evidence fields are exact.
- [x] What is lossy in each direction is listed.
- [x] Error codes come from product scope §6.8, the shared error table.
- [x] Agent section text and merge rules are exact.
- [x] No Spec Kit, Python or network dependency.

## Analysis

- [x] Spec 008 data model confirms requirement fields `acceptanceCriteria`, `actors`, `preconditions`, `postconditions`, `priority` and the `test-spec` field `scenarios` (008 data model §3.1, requirement fields, and §3.8, test-spec fields).
- [x] Spec 009 contract confirms the change set create call used by import (009 contract, `createChangeset`; call shape in contracts/speckit-mapping.md, "Files exported by SpecCraft").
- [x] Spec 011 exports `listToolNames()` from `src/mcp-server.js` (011 FR-017 and task T023a).
- [x] Spec 011 keeps export, import and generate off MCP (011 MCP tools contract, the list of service methods kept off MCP).
- [x] The export audit record uses the 008 audit fields (`operation: "export"`, `target: "*"`). `export` was added to the 008 operation list.
- [x] Implementation analysis, 2026-12-18: six contradictions between this spec and the 008 schema or decision D-32 were found and resolved; see [tasks.md](../tasks.md), Analysis A1–A6.
- [x] Owner confirms the Open choices: the `export` audit operation (also used by agent file generation, A3), the import change set title `Import <path>`, and the resolutions A1–A6. *(Confirmed as built 2026-12-18.)*
