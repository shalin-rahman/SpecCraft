# Specification Quality Checklist: MCP and HTTP adapters

**Purpose**: Check that the spec is complete before implementation starts
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Every user story has an independent test and Given/When/Then scenarios.
- [x] Each tool has a name, input schema, output, service method and permission ([contracts/mcp-tools.md](../contracts/mcp-tools.md)).
- [x] Each route has a method, path, body, success status, extra errors and service call ([contracts/http-routes.md](../contracts/http-routes.md)).
- [x] The CLI, MCP and HTTP mapping table lists every service method.
- [x] Error codes and HTTP statuses match product scope section 6.8, where the error table is.
- [x] Actor rules match product scope section 6.5, where actors are defined.
- [x] Removed routes are named, with decision D-15 (replace in place, no aliases).
- [x] No tool approves items or applies change sets (decision D-13).
- [x] Every task names its test file, test name and assertion.
- [x] Old test names to rewrite are listed word for word.

## Analysis

- [x] `createPlatformServer` and `isLoopbackAddress` keep their exports. Their only importers are `src/server.js` and `test/platform-http.test.js`.
- [x] Body and rate-limit defaults are unchanged (FR-015).
- [x] Spec 010 CLI command names are not final. The mapping table follows this draft and defers to spec 010. *Closed 2026-12-18: spec 010 is built and every command in the [mapping table](../contracts/http-routes.md) exists in `src/cli.js`.*
- [x] Service methods from specs 012 to 017 do not exist yet. Their tools and routes are tested with `test.skip` until they land. *Closed 2026-12-18: all methods in the mapping table exist in `src/spec-service.js`, and no test under `test/` is skipped.*
- [x] Docs that list removed routes are outside this feature's write scope (T053). *Closed 2026-12-18: the owner asked for the docs update; see T053 in [tasks.md](../tasks.md).*
- [x] `POST /api/init` and the `resolveFinding` human rule for `accepted-risk` and `false-positive` are not in the product scope route list. They are added here and in spec 012; confirm with the owner. *Owner, 2026-12-18: keep `/api/init` (D-37); every resolution, `fixed` included, needs a human (D-38).*
