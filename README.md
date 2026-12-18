# SpecCraft

**Keep your project's requirements, decisions and evidence in Git, check them against the code, and give every AI coding agent the same approved context.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](package.json)
[![MCP server](https://img.shields.io/badge/MCP-stdio%20server-6E56CF)](docs/user-guide.md#connect-an-agent-over-mcp)
[![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange)](docs/progress-tracker.md)

![SpecCraft as a knowledge layer between requirements, code, tests and coding agents](assets/03-speccraft-knowledge-layer.jpg)

SpecCraft is a local-first project knowledge layer. Requirements, rules, decisions, tests and their evidence live in a `.spec/` folder as plain JSON, versioned with your code. A CLI, an MCP server and a local HTTP API all read and change that store through one service, so a person in the terminal and an agent in the editor see the same approved knowledge.

## Why

Coding agents read whatever is in front of them. Requirements live in tickets, decisions live in chat, and the code drifts away from both. SpecCraft is meant to close that loop:

- **One approved source.** Requirements are stored next to the code, in Git, with a hash-chained audit log.
- **People approve, agents propose.** Repository scans and agents create candidates. Only a human actor can approve, reject or apply a change set.
- **Spec vs code checks.** `sync` and `verify` compare approved requirements with the code and report what is missing, partial, contradicting or undocumented.
- **Small, relevant context.** `context` builds a token-budgeted package for one item, with secrets redacted, for an agent to read.
- **Impact before change.** `impact` and `trace` follow links and code edges to show what a change may affect.

## Quick start

SpecCraft needs Node.js 22 or later.

Once the package is on npm, run it in the repository you want to describe with `npx`, with nothing else installed:

```bash
npx speccraft init      # create the .spec/ store
npx speccraft reverse   # propose candidate items from the code
npx speccraft serve     # local HTTP API
npx speccraft mcp       # MCP server for a coding agent
```

SpecCraft is not published to npm yet. Until it is, run it from a checkout:

```bash
git clone https://github.com/shalin-rahman/SpecCraft.git
cd SpecCraft
npm install
npm link          # puts `speccraft` on your PATH
```

Then, in the repository you want to describe:

```bash
speccraft init
speccraft add requirement --title "Refund approval" \
  --statement "An ops lead approves refunds over 500 EUR." --field kind=functional
speccraft evidence add --kind code --path src/refunds.js --lines 10-24 --attach-to REQ-0001
speccraft propose REQ-0001
speccraft approve REQ-0001 --rationale "Matches the finance policy"
```

Compare the approved spec with the code:

```text
$ speccraft sync
REQ-0001  partial  medium  unmatched-clause
REQ-0002  missing  high
REQ-0003  contradiction  high
undocumented  low  code:src/membership.js#reopenMembership
0 covered, 1 partial, 1 missing, 1 contradiction, 0 stale, 0 unverifiable, 1 undocumented
```

Start from an existing codebase (brownfield): `speccraft reverse` proposes candidate items from routes, exported functions and tests. Every candidate stays a candidate until a person approves it.

## Connect a coding agent (MCP)

Add SpecCraft to your agent's MCP configuration, with the repository as the working directory:

```json
{ "command": "speccraft", "args": ["mcp"] }
```

The server offers 19 tools for reading, searching, tracing, impact, context building and proposing changes. No tool approves an item; a person does that with the CLI or the HTTP API. Details: [Connect an agent over MCP](docs/user-guide.md#connect-an-agent-over-mcp).

## HTTP API

```bash
speccraft token create --actor human:alice --kind human
speccraft serve
```

The API listens on `http://127.0.0.1:8787`. Every route except `GET /api/health` needs `Authorization: Bearer <token>`, and the token decides the actor. The server refuses a non-loopback host until an actor has a token, limits bodies to 1,000,000 bytes and requests to 60 per minute per peer, and never executes repository code. Routes: [user guide](docs/user-guide.md#start-the-http-api).

## What works today

| Capability | Command | Status |
| --- | --- | --- |
| `.spec/` store in Git, hash-chained audit log | `init`, `doctor`, `audit` | Done |
| Item lifecycle, change sets, human-only approval | `add`, `propose`, `approve`, `changeset` | Done |
| Deterministic spec review findings | `review`, `findings` | Done |
| Brownfield candidates from code | `reverse` | Done |
| Spec vs code comparison | `sync`, `verify` | Done |
| Impact and trace | `impact`, `trace` | Done |
| Token-budgeted context with redaction | `context` | Done |
| MCP server and HTTP API | `mcp`, `serve` | Done |
| Spec Kit export and import | `export`, `import` | Planned ([spec 017](specs/017-speckit-agent-interop/spec.md)) |
| Web review UI | `/ui/` | Planned ([spec 018](specs/018-web-review-ui/spec.md)) |
| npm package, CI, quality scoring | `npx speccraft` | In progress ([spec 019](specs/019-release-quality-gates/spec.md)) |

Live status per spec: [progress tracker](docs/progress-tracker.md).

### Limits

JavaScript and TypeScript are parsed with Babel; Python extraction is lexical and conservative. Parser output is evidence, not business intent, and SpecCraft does not claim semantic understanding of your code. Everything runs locally. The file-backed audit, queue and identity adapters are reference implementations, not a managed production deployment; team-server work is in the [v2 plan](docs/v2-team-server-plan.md).

## How it compares

SpecCraft is not a replacement for spec-driven tools such as GitHub Spec Kit. Those help you write a spec before a feature; SpecCraft keeps the approved knowledge around after it ships, checks it against the code, and serves it to any agent over MCP. Spec Kit export and import are planned so the two can share files.

## Documentation

**Using SpecCraft**
- [User guide](docs/user-guide.md): CLI, HTTP API, MCP, providers
- [Workspace setup](docs/workspace-setup.md)

**Design and scope**
- [v1 product scope](docs/product-scope.md): acceptance criteria, contracts, decision log
- [Platform specification](docs/platform-specification.md)
- [Semantic graph specification](docs/semantic-graph-specification.md) and [implementation plan](docs/semantic-graph-implementation-plan.md)
- [v2 team server plan](docs/v2-team-server-plan.md)

**Security**
- [Threat model](docs/threat-model.md)
- [Security review runbook](docs/security-review-runbook.md)
- [Security policy](SECURITY.md)

**Background**
- [Research article](docs/speccraft-research-article.md) and [figures](assets/README.md)
- [Requirements overview](docs/speccraft-requirements-specification.md)
- [Evaluation notes](docs/requirements-engineering-evaluation.md)

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: behavior changes go through a spec in `specs/`, and `npm test` must pass. Agent and contributor rules are in [AGENTS.md](AGENTS.md).

If SpecCraft is useful to you, a star helps other people find it.

## License

[MIT](LICENSE)
