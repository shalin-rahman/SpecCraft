# Feature Specification: Release packaging and quality gates

**Feature Branch**: `019-release-quality-gates`
**Created**: 2026-11-27
**Status**: Partly implemented, 2026-12-18. Packaging, CI workflows, the network blocker, coverage and quality scoring are built. Still open: a person's review of the draft labelled sets (T018), a first CI run on GitHub, and the committed 10k baseline (T014). See [tasks.md](tasks.md)
**Scope**: [product scope](../../docs/product-scope.md), §8 (performance and quality targets), requirement FR-022 and criteria AC-11, AC-16, AC-17

## User Scenarios & Testing

### User Story 1 - Install and run from npm (Priority: P1)

A developer runs `npx speccraft --help` on Windows, macOS or Linux with Node 22 or later. It prints help. `npx speccraft init`, `reverse`, `serve` and `mcp` work with nothing else installed.

**Why this priority**: v1 ships as an npm package. If install fails, nothing else matters.

**Independent Test**: In CI, `npm pack`, then run `npx --yes ./speccraft-<version>.tgz --help` in an empty folder on all three OSes.

**Acceptance Scenarios**:

1. **Given** the packed tarball, **When** it is listed with `tar -tzf`, **Then** it contains `bin/speccraft.js`, `src/`, `web/review/`, `styles.css`, `LICENSE`, `README.md`, `CHANGELOG.md`, `package.json`, and nothing from `test/`, `specs/`, `docs/`, `benchmarks/` or `.spec/`.
2. **Given** the tarball installed in an empty folder, **When** `npx speccraft --version` runs, **Then** it prints the `package.json` version and exits 0.
3. **Given** the tarball, **When** `import { createSpecService } from "speccraft"` runs in an ESM script, **Then** the import works.

### User Story 2 - CI blocks regressions (Priority: P1)

Every pull request runs tests on three OSes and two Node versions, a coverage gate, an offline run and a 1k-file benchmark. A failing gate blocks merge.

**Why this priority**: The §8 targets mean nothing unless they are checked on every change.

**Independent Test**: Open a PR that drops coverage below 85% and one that adds a network call to the repository scanner. Both fail CI.

**Acceptance Scenarios**:

1. **Given** a PR, **When** CI runs, **Then** jobs `test`, `coverage`, `offline`, `bench` and `quality` all run.
2. **Given** line coverage of `src/` below 85%, **When** the coverage job runs, **Then** it fails.
3. **Given** code that opens a socket to any host other than loopback during tests, **When** the offline job runs, **Then** it fails with `Network access blocked: <host>` (AC-11).
4. **Given** the 1k benchmark misses a scaled target, **When** the bench job runs, **Then** it fails and uploads the results file.

### User Story 3 - Measure quality against labelled sets (Priority: P2)

A maintainer runs `npm run bench:quality`. It runs each of the seven evaluation problems plus context relevance against labelled sets and prints precision, recall and pass/fail against the §8 targets.

**Why this priority**: Candidate and finding quality is what makes SpecCraft worth trusting. It must be measured, not claimed.

**Independent Test**: Run `npm run bench:quality` on the committed sets. It prints one line per set and writes `benchmarks/results/quality-<date>.json`.

**Acceptance Scenarios**:

1. **Given** the labelled sets, **When** scoring runs, **Then** it prints for each set: name, cases, precision, recall, target, PASS/FAIL/REPORT.
2. **Given** finding precision across ambiguity, incompleteness and contradiction below 0.80, **When** scoring runs, **Then** it exits 1.
3. **Given** change-impact recall below 0.80 or precision below 0.70 (decision D-26), **When** scoring runs, **Then** it exits 1.
4. **Given** any set has `reviewStatus: "draft"`, **When** scoring runs with `--release`, **Then** it exits 1 with `Labelled set <name> is not reviewed`.

### User Story 4 - Cut a release (Priority: P2)

A maintainer follows `docs/releasing.md`, updates `CHANGELOG.md`, tags `v0.x.y`, and the release workflow publishes to npm with provenance.

**Independent Test**: Dry-run the release workflow with `npm publish --dry-run` on a test tag.

**Acceptance Scenarios**:

1. **Given** a tag `v0.2.0` and `package.json` version `0.2.0`, **When** the release workflow runs, **Then** it runs all gates, then `npm publish --provenance --access public`.
2. **Given** a tag that does not match the `package.json` version, **When** the workflow runs, **Then** it fails before publishing.

### Edge Cases

- Node 21 or older: `bin/speccraft.js` prints `SpecCraft needs Node.js 22 or later. You have <version>.` and exits 1.
- Coverage on Node older than 22.8: `npm run test:coverage` prints `Coverage gate needs Node.js 22.8 or later.` and exits 2. CI runs coverage on Node 22 only.
- Benchmark machine is slower than CI: results always record OS, CPU model, core count, Node version and total memory, so numbers are compared on like hardware.
- The fixture folder is missing: `bench` generates it first, in `<os temp>/speccraft-bench/<scale>/` (outside the working tree since 2026-12-17, spec 021). `benchmarks/.generated/`, the generator's own default, is gitignored.
- Default `node --test` discovery matches JS files under any `test/` folder, including `test/fixtures/`, and would run fixture code. `npm test` therefore lists `test/*.test.js` explicitly.

## Requirements

### Functional Requirements

- **FR-001**: `package.json` MUST set `bin`, `files`, `exports`, `engines` and scripts as in [contracts/package-json.md](contracts/package-json.md), and MUST NOT set `"private": true`.
- **FR-002**: The repository MUST have a `LICENSE` file whose licence matches `package.json` `license`.
- **FR-003**: `scripts/run-tests.js` MUST run every `test/*.test.js` file with `node --test`, and with `--coverage` MUST enforce 85% line coverage of `src/**`.
- **FR-004**: CI MUST run the jobs in [contracts/ci-workflows.md](contracts/ci-workflows.md) on every pull request and push to `main`.
- **FR-005**: `test/support/block-network.js` MUST make `net.connect`, `net.createConnection`, `tls.connect`, `dns.lookup` and global `fetch` throw for any host other than `127.0.0.1`, `::1` and `localhost`.
- **FR-006**: `benchmarks/generate-fixture.js` MUST produce the same files for the same `files` and `seed`.
- **FR-007**: `benchmarks/run.js` MUST measure each performance target in §8 and compare it to the thresholds in [data-model.md](data-model.md).
- **FR-008**: `benchmarks/score.js` MUST score the labelled sets in `benchmarks/labelled/` with the rules in [data-model.md](data-model.md), using `evaluateLabels` from `src/benchmark.js`.
- **FR-009**: Every labelled set MUST declare `reviewStatus`. Only a human may change it to `reviewed`, by editing the file and naming themselves in `reviewedBy`. Agents MUST NOT set it.
- **FR-010**: Releases MUST follow semver. The version stays `0.x` until every v1 acceptance criterion (AC-01 to AC-17) passes.
- **FR-011**: `CHANGELOG.md` MUST use the Keep a Changelog format with an `Unreleased` section.
- **FR-012**: The existing exports `runRepositoryBenchmark` and `evaluateLabels` of `src/benchmark.js` MUST keep their signatures.

### Key Entities

- **Benchmark result**: one JSON file per run; see [data-model.md](data-model.md).
- **Labelled set**: one JSON file per problem; see [data-model.md](data-model.md).
- **Release checklist**: [contracts/release-checklist.md](contracts/release-checklist.md).

## Success Criteria

### Measurable Outcomes

- **SC-001**: `npx --yes ./speccraft-*.tgz --help` exits 0 on `ubuntu-latest`, `windows-latest` and `macos-latest` (AC-17).
- **SC-002**: The offline job passes with the network blocker loaded (AC-11).
- **SC-003**: The 10k scheduled benchmark meets every §8 performance target (AC-16).
- **SC-004**: `npm run bench:quality -- --release` exits 0 before the first `0.x` release that claims the §8 quality targets.

## Assumptions

- GitHub Actions is the CI. The workflows use only first-party actions (`actions/checkout`, `actions/setup-node`, `actions/upload-artifact`).
- The npm package name is `speccraft`. Its availability on the npm registry is not yet confirmed. If npm refuses it, the package is `spec-craft` with bin `speccraft` (decision D-28); see the release checklist.
- The licence choice and the removal of `"private": true` are done by the main session (tasks T001, T002).
- Method names for the quality adapters come from specs 012 to 016. `benchmarks/adapters.js` is the one place to update if they change.
