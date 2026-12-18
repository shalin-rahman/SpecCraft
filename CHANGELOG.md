# Changelog

All notable changes to SpecCraft are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Versions stay `0.x` until every v1 acceptance criterion (AC-01 to AC-17 in [product scope](docs/product-scope.md)) passes.

## [Unreleased]

The v1 build, spec by spec. Each line links the feature spec that describes it.

### Added

- Spec 008, [`.spec/` store](specs/008-spec-store/spec.md): requirements, decisions, rules and other items as one JSON file each in Git, with schema checks and an audit log.
- Spec 009, [item lifecycle and service layer](specs/009-item-lifecycle/spec.md): draft → proposed → approved → deprecated, change sets, actors and one service API behind every adapter.
- Spec 010, [`speccraft` CLI](specs/010-cli/spec.md): `init`, `add`, `show`, `list`, `doctor` and the other commands, with `--json` and stable exit codes.
- Spec 011, [MCP and HTTP adapters](specs/011-mcp-http-adapters/spec.md): `speccraft mcp` (stdio) and `speccraft serve` (local HTTP API) over the same service.
- Spec 012, [spec review engine and findings](specs/012-spec-review-findings/spec.md): ambiguity, incompleteness and contradiction findings with a resolve flow.
- Spec 013, [brownfield candidates with evidence](specs/013-brownfield-candidates/spec.md): `speccraft reverse` proposes candidate items from code, including guard rules; every candidate stays unapproved until a person approves it.
- Spec 014, [spec-vs-code comparison](specs/014-spec-vs-code/spec.md): `sync` and `verify` report missing, partial, contradicting and undocumented code.
- Spec 015, [token-budgeted context compiler](specs/015-context-compiler/spec.md): `speccraft context` builds a redacted context package within a token budget.
- Spec 016, [impact analysis and incremental sync](specs/016-impact-incremental-sync/spec.md): `impact`, `trace` and a sync that rescans only changed files.
- Spec 017, [Spec Kit interop and agent instruction files](specs/017-speckit-agent-interop/spec.md): import and export of Spec Kit folders, and generated agent instruction files.
- Spec 018, [web review UI](specs/018-web-review-ui/spec.md): planned, not built yet.
- Spec 019, [release packaging and quality gates](specs/019-release-quality-gates/spec.md): npm package entry (`bin`, `exports`, `files`), Node version check, CI workflows, network blocker for the offline job, performance benchmark (`npm run bench`) and labelled-set scoring (`npm run bench:quality`). The labelled sets are drafts until a person reviews them.
- Spec 020, [store read snapshots](specs/020-store-read-snapshots/spec.md): long-running servers reuse parsed store reads while files are unchanged.
- Spec 021, [faster incremental sync](specs/021-incremental-sync-speed/spec.md) on large stores.
- Spec 022, [name-based paging](specs/022-paged-item-listing/spec.md) for unfiltered item lists.

### Changed

- Node.js 22 or later is required (decision D-25). `speccraft` exits 1 with a message on older versions.
- Spec 016: a scan now reads up to 10,000 files by default, set with `settings.scan.maxFiles`. Before, the limit was a fixed 2,000 files.
- HTTP tokens expire after 90 days, or after `token create --expires <days>` (1 to 3650). Tokens created earlier keep working without expiry; `doctor` warns about them and about tokens that expired or expire within 14 days. `token list` shows the expiry (D-49, [spec 026](specs/026-token-expiry/spec.md)).
- Context packages for a requirement with no approved implementation link add up to three suggested code blocks, marked "suggested, not approved" (D-40, [spec 024](specs/024-context-suggested-code/spec.md)).
- The context manifest names its token estimate in a new `estimator` field (`chars/4`). The budget holds for that estimate, not for a model's own tokenizer (D-50).
- `impact` no longer spreads through workflows, actors, entities, shared code files or `calls` edges, and follows imports one level from a changed file (D-39, [spec 023](specs/023-impact-fan-out/spec.md)). `trace` is unchanged.
- `npm run bench` gates `contextMs` on the p95 of 50 context builds, like reads; the slowest build is kept as `raw.contextMaxMs` (D-44).

### Removed

- HTTP route `POST /api/init`. Every route needs a token, and tokens need an existing store, so the route could never create one. Create stores with `speccraft init` (D-43).
- `npm run test:unit` is removed. `npm test` runs `test/*.test.js` only, so code under `test/fixtures/` is never executed.
