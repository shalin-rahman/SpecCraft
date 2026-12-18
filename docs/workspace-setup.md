# SpecCraft workspace setup and agent guide

This guide records the verified local setup, current behavior, and the project rules that Codex and other coding agents should follow. It distinguishes the working reference runtime from architectural targets.

## Runtime setup

- Node.js 22 or newer is required by `package.json` (decision D-25); `bin/speccraft.js` exits 1 with a message on older versions. `npm run test:coverage` needs 22.8 or newer. This workspace was last checked on 2026-12-16 with Node.js v26.15.0 and npm 11.21.3 (earlier with v24.13.1). Node 14 or older cannot run `npm test`: `node --test` does not exist there.
- `package.json` and `package-lock.json` define the JavaScript dependencies; the parser runtime dependency is `@babel/parser`.
- In a fresh checkout, use `npm ci` when the lockfile is present and synchronized, then run `npm test`. `npm ci` removes an existing `node_modules` before installing, so do not use it when preserving a populated working tree matters. For an already initialized checkout, use the installed dependencies and run tests directly.
- The project currently defines `npm test`, `npm run test:coverage`, `npm run platform`, `npm run progress`, `npm run bench` and `npm run bench:quality`. There is no configured lint, type-check, or build command.

## Local commands

Run the test suite:

```powershell
npm test
```

Start the local API:

```powershell
node bin/speccraft.js token create --actor human:alice --kind human
node bin/speccraft.js serve
```

`serve` works on the `.spec/` store found from the working directory (or `--root`) and binds to `127.0.0.1:8787` by default; use `--host` and `--port`, or `SPECCRAFT_HOST`, `SPECCRAFT_PORT` and `PORT`. `npm run platform` starts the same server with the root from `SPECCRAFT_ROOT` or the working directory. The server will not bind to a non-loopback host until an actor has a token. The service does not execute scanned code.

`serve` and `mcp` watch the `.spec/` folders, so repeated reads can skip checking each store file. SpecCraft writes from any process are seen on the next read. A file edited in place by hand is seen once the operating system reports the change, and after 5 seconds at most. Set `SPECCRAFT_STORE_WATCH=0` to turn watching off, for example on a network drive where file events are unreliable; every read then checks every file (see [spec 020](../specs/020-store-read-snapshots/spec.md)).

In a second terminal, call it with the printed token:

```powershell
$headers = @{ Authorization = "Bearer <token>" }
Invoke-RestMethod http://127.0.0.1:8787/api/whoami -Headers $headers
```

Every route except `GET /api/health` needs a token, also from loopback; `PLATFORM_TOKEN` is no longer read. The old `/api/scan`, `/api/reconstruct`, `/api/drift` and `/api/proposals` routes were removed and return 404. Paths in requests go through the same root check as the CLI, which resolves symlinks and junctions before checking containment. Request bodies are limited to 1,000,000 bytes, the default per-peer request limit is 60 per minute, and limiter storage is capped at 10,000 buckets. `PROVIDER_CONFIG` supplies provider configuration as JSON text. Keep credentials outside source control; see [the user guide](user-guide.md) and [provider specification](provider-specification.md).

Agents connect with `node bin/speccraft.js mcp`, an MCP server on stdio; see [the user guide](user-guide.md#connect-an-agent-over-mcp).

### Performance benchmark

```powershell
npm run bench -- --scale 1000
npm run bench -- --scale 10000
```

The benchmark generates a test repository with the given number of source files, syncs it, and times sync, reads, MCP calls and context builds against the limits in [spec 019](../specs/019-release-quality-gates/data-model.md). It prints one line per metric with `pass` or `fail`, saves the numbers to `benchmarks/results/<scale>-<date>.json`, and exits 1 if any limit is missed. A 10k run takes about 5 minutes.

The test repository goes in your temp folder (`speccraft-bench/<scale>`), not in the project. At 10k files a full sync writes about 30,000 finding files. When the test repository sat inside the project, Git tools and the editor kept rescanning those files and slowed down the timed steps. Timings also move with the disk and with other load, so close heavy programs first and run it twice before trusting a failure. On the Windows laptop used for the spec 019 runs, file checks were about 15–20% slower on C: than on D:.

### Coverage, offline run and quality scores

```powershell
npm run test:coverage
$env:NODE_OPTIONS = "--import=file:///D:/path/to/SpecCraft/test/support/block-network.js"; node scripts/run-tests.js; Remove-Item Env:NODE_OPTIONS
npm run bench:quality
```

- `npm run test:coverage` runs the tests with Node's built-in coverage and fails below 85% of lines in `src/`. It needs Node 22.8 or newer. On 2026-12-18 it reported 95.3% of lines.
- The offline run loads `test/support/block-network.js` into every Node process. Any connection or DNS lookup for a host other than `127.0.0.1`, `::1` or `localhost` then throws `Network access blocked: <host>`. Give the blocker as an absolute `file:` URL, because tests start the CLI from temporary folders. Run `node scripts/run-tests.js` rather than `npm test`, so npm itself does not load the blocker.
- `npm run bench:quality` scores the labelled sets in `benchmarks/labelled/` against the product scope §8 quality targets. It prints one line per set and per gate, saves `benchmarks/results/quality-<date>.json` with the missing and unexpected keys of every case, and exits 1 if a gate fails. It takes about 2 minutes. The sets are drafts written by an agent; `--release` fails until a person has reviewed each one and set `reviewStatus` to `reviewed` (spec 019 task T018). On 2026-12-18 the drafts missed two gates: impact precision 0.40 (target 0.70) and context relevance 0.78 (target 0.80).

## Verified current state

The current local reference implementation provides:

- requirement validation and analysis, plus separate typed knowledge-graph and review-transition primitives;
- repository scanning with root scoping, ignored secret/dependency paths, file-size/file-count limits, and content hashes;
- Babel-based JavaScript/TypeScript syntax extraction and conservative lexical Python extraction;
- a code graph with file/symbol nodes and observed import, route, test, and limited same-file call edges;
- deterministic selection of the first 10,000 sorted supported source paths by default (`settings.scan.maxFiles`), an incremental scan cache for `sync`, scan-backed relative JavaScript/TypeScript import resolution, and line-qualified Python symbol IDs;
- project trace normalization through the typed graph contract, retaining API-contract, permission, and decision collections;
- bounded breadth-first graph traversal with per-invocation adjacency indexes;
- an HTTP API (`speccraft serve`) and an MCP server on stdio (`speccraft mcp`) over the same service as the CLI (spec 011), with per-actor tokens for HTTP and agent-only MCP sessions that can propose but not approve;
- `speccraft reverse` (spec 013): proposed `api`, `requirement`, `test-spec` and `rule` candidates from routes, exported functions, tests and `if (…) throw` guards in exported JS/TS functions, each with a captured evidence record (path, line range, content hash). Candidates stay `proposed` with confidence below 0.6 until a person reviews them. A rejected candidate stays away while the code behind it is unchanged; after those lines change it can be proposed again and names the rejected item it replaces. There is no semantic intent recovery;
- `speccraft sync` and `speccraft verify` (spec 014): each approved requirement classed as covered, partial, missing, contradiction, stale or unverifiable, plus exported code no link or evidence mentions, written to `.spec/.cache/verification.json`. Classes come from approved links, term matching between acceptance criteria or linked rule conditions and the linked code, `contradicts` links, an `if (x === value) throw` pattern check, and evidence content hashes. This is term matching, not semantic proof. `sync` records findings and one audit record; `verify` writes only the cache and exits 10 at `--fail-on`. Every run scans the whole repository;
- added/removed/changed file hash drift, not semantic specification drift;
- basic graph traversal/coverage and requirement impact helpers, without a unified canonical graph;
- local file-backed and in-memory reference adapters alongside production contracts.
- HS256/RS256 identity verification against an explicit secret or configured HTTPS JWKS URL. The HTTP API does not use this adapter for its own authentication.
- local identity provider setup that rejects missing issuer/audience and missing or conflicting key sources.
- local file-backed stores with serialized mutations, exclusive unique temporary files, atomic replacement, and stale queue-lock recovery; this is not distributed coordination infrastructure.
- a `.spec/` file store (`src/spec-store.js`, with `spec-schema.js`, `stable-json.js` and `spec-errors.js`): one byte-stable JSON file per item, link and change set, schema validation, optimistic versions under `.spec/.lock`, and a hash-chained audit log. The service layer (spec 009) and `src/actor-tokens.js` open it; the CLI, HTTP API and MCP server go through the service.
- a local file-backed queue with claim-token fencing and test-owned temporary directories; this is not distributed queue infrastructure.
- focused modules under `src/` for file persistence and queues, local identity, environment-backed secrets, in-memory adapters, and security review. `production-infrastructure.js` keeps the former imports available as a compatibility barrel.

The complete suite passed 44 tests on 2026-09-27 after the infrastructure modules were split and direct-import compatibility was checked. Earlier checkpoints had 42 tests after graph, scan-boundary, identity-configuration, and queue regressions; 28 after the runtime-security slice; and 25 after the parser/API repair pass. Details and remaining architectural gaps are tracked in [the implementation plan](semantic-graph-implementation-plan.md). Re-run `npm test` for the current checkout; this recorded result is evidence from that date, not a guarantee for future changes.

## Project knowledge and change workflow

Treat the repository as the authority for current behavior, then compare tests, specifications, architecture documents, research material, and plans. Maintain an explicit distinction between current behavior, target behavior, and the gap. Do not present a target document as proof of implementation.

For substantial behavior changes and refactors, use the installed Spec Kit skills and keep the artifacts under `specs/`:

1. Write the user need and acceptance scenarios in `spec.md`.
2. Record the technical approach, affected files, constraints, and verification in `plan.md` and its supporting design files.
3. Turn that plan into ordered, file-specific work in `tasks.md`.
4. Run the cross-artifact analysis before implementation; fix contradictions at the source.
5. Implement the tasks, verify them, and converge the task list with any remaining work.

Small typo fixes and isolated prose edits do not need a feature spec. For behavior changes:

1. Inspect the affected code, its consumers, tests, and governing specification before writing the feature plan.
2. State the intended behavior and compatibility boundary in the artifacts.
3. Make the smallest safe change and add/adjust focused tests.
4. Run `npm test` and review the diff.
5. Update the governing specification and user-facing docs where behavior changed.
6. Keep remaining gaps, uncertainty, and production-only work explicit.

Repository-derived and AI-inferred knowledge remains evidence or a candidate. Human review is required before authoritative knowledge changes. Preserve provenance, confidence, review state, and the source needed to audit a claim. Record contradictions for review; do not silently resolve them.

## Official setup references

- [Codex custom instructions with `AGENTS.md`](https://developers.openai.com/codex/guides/agents-md): project instruction discovery, scope, and layering. Project-level guidance belongs in this repository; global Codex home configuration is separate.
- [OpenAI guidance on keeping `AGENTS.md` useful](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra): keep instructions current and concise, point to relevant docs contextually, and avoid making every task load the whole repository map.
- [npm `ci` documentation](https://docs.npmjs.com/cli/v11/commands/npm-ci/): clean, lockfile-based installation behavior, including removal of an existing `node_modules` directory.
- [Node.js v20 documentation](https://nodejs.org/docs/latest-v20.x/api/): official API reference for the project's minimum supported major version.
- [Node.js ECMAScript modules](https://nodejs.org/docs/latest-v20.x/api/esm.html): module behavior used by this ESM package.
- [Babel parser documentation](https://babel.dev/docs/babel-parser): parser interface and syntax options used for JavaScript and TypeScript extraction.
- [GitHub Spec Kit documentation](https://github.github.com/spec-kit/): the upstream workflow reference. Spec Kit is installed for SpecCraft development; it is not a SpecCraft runtime dependency or provider integration.
- [Spec Kit guide for existing projects](https://github.github.com/spec-kit/guides/existing-projects.html): brownfield adoption guidance. The Codex integration and templates are installed under `.agents/skills/` and `.specify/`.
- [OpenSpec documentation](https://openspec.dev/): current upstream workflow documentation. SpecCraft only stores an example ID named `open-spec`; it does not integrate with OpenSpec yet.
