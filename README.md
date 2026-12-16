# SpecCraft

SpecCraft is a project knowledge layer for requirements, rules, decisions, evidence, implementation links, and tests.

It is designed to keep project understanding stable while teams move between editors, workflow tools, and coding assistants.

## Project layout

```text
spec-craft/
├── assets/       Article images and asset index
├── docs/         Requirements, evaluation notes, and final article
├── src/          Runtime code, repository analysis, graph, drift, and API
├── test/         Node unit tests
├── index.html    Static product page
├── styles.css    Product page styles
└── script.js     Product page behavior
```

## Run the unit tests

Requires Node.js 20 or newer.

```powershell
npm test
```

Run the HTTP API on a repository that has a `.spec/` store:

```powershell
node bin/speccraft.js token create --actor human:alice --kind human
node bin/speccraft.js serve
```

The API listens on `http://127.0.0.1:8787` by default and serves the `.spec/` store through the same service as the CLI: items, links, trace and impact, context, review findings, sync, change sets and the audit log. Every route except `GET /api/health` needs `Authorization: Bearer <token>`, also from loopback; the token decides the actor. The server will not bind to a non-loopback host until an actor has a token. Request bodies are limited to 1,000,000 bytes and requests to 60 per minute per peer address. The service never executes repository code.

Coding agents connect with `node bin/speccraft.js mcp`, an MCP server on stdio. Agents can read and propose; only a person approves. See [the user guide](docs/user-guide.md#start-the-http-api) for routes, tokens and the MCP setup.

## Preview the product page

```powershell
python -m http.server 8000
```

Open `http://localhost:8000`.

## Documentation

- [v1 product scope](docs/product-scope.md): what v1 is, acceptance criteria, shared contracts, decisions
- [Workspace setup and agent guide](docs/workspace-setup.md)
- [Codex and contributor instructions](AGENTS.md)
- [Requirements overview](docs/requirment-spec-of-SpecCraft.md)
- [Evaluation notes](docs/evaluations_requirment_engineerings.md)
- [Implementation principles prompt](docs/review-feedback.md)
- [Research article](docs/speccraft-research-article.md)
- [Conversation article](docs/SpecCraft_Conversation_Article.docx)
- [Product specification](docs/SpecCraft_Product_Specification_v1.0.docx)
- [MVP implementation plan](docs/mvp-implementation-plan.md)
- [Platform specification](docs/platform-specification.md)
- [Provider specification](docs/provider-specification.md)
- [User guide](docs/user-guide.md)
- [Semantic graph specification](docs/semantic-graph-specification.md)
- [Semantic graph implementation plan](docs/semantic-graph-implementation-plan.md)
- [v2 team server plan](docs/v2-team-server-plan.md)
- [Project standards](docs/project-standards.md)
- [Threat model](docs/threat-model.md)
- [Security review runbook](docs/security-review-runbook.md)
- [Asset index](assets/README.md)

## Current scope

The implementation includes a requirements model and a local platform reference implementation for repository scanning, Babel-based JavaScript/TypeScript extraction, conservative lexical Python extraction, code graph construction, per-symbol brownfield candidates, file-hash drift detection, substring-based repository context, and HTTP access. Parser observations are evidence; they do not establish business intent or semantic correctness.

Repository-derived results are deliberately marked as candidates. The file-backed audit, collaboration, queue, and outbox adapters are local references. Production deployment still needs managed identity, durable managed storage, distributed rate limiting, external secret management, encryption, and an independent security review.

The v1 target (a `.spec/` store in Git, CLI, MCP server, spec review, spec-vs-code checks, budgeted context, Spec Kit import and export, and a review UI) is defined in [docs/product-scope.md](docs/product-scope.md) and broken into feature specs `specs/008-*` to `specs/019-*`. None of it is built yet.
