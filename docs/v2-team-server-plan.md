# v2 team server plan

**Status**: Plan for v2. Nothing here is built or scheduled. v1 scope is in [product-scope.md](product-scope.md).
**Date**: 2026-11-27
**Replaces**: production-readiness-specification.md, production-service-specification.md, production-implementation-plan.md, production-delivery-backlog.md, launch-readiness-plan.md and managed-stack-selection.md, merged here on 2026-11-27. Git history keeps the originals.

v1 is local-first. Its optional server is for one team on one shared token (product-scope decision D-02). v2 turns that server into a multi-tenant service with real user identities. This file says what v2 needs, in what order, and how each part is accepted.

## 1. What exists today and what it is not

The repository has local reference adapters. They support development and tests. They are not managed services.

| Area | What exists | Limit |
| --- | --- | --- |
| HTTP body limit | Streaming 1,000,000-byte limit in `src/platform-http.js` | Per process |
| Access | Loopback only when no token is set; timing-safe bearer check on `PLATFORM_TOKEN` | One shared token, no users |
| Rate limiting | Per-process fixed window keyed by peer address, 60 requests per 60 s, 10,000 buckets | Returns 429 with JSON `retryAfterSeconds: 60`, a fixed value, and no `Retry-After` header. v1 spec 011 adds the header with the real reset time |
| `DistributedRateLimiter` | An in-memory limiter under a misleading name | Not shared across processes. Kept as an alias; v2 adds a real shared backend |
| Secrets | `VaultSecretProvider` and `EnvironmentSecretProvider` in `src/local-secrets.js` | Both read `SPECCRAFT_*` environment variables. No vault is involved. The name is kept as an alias |
| Identity | `src/local-identity.js` verifies HS256 keys or RS256 signatures from an HTTPS JWKS URL | Not wired into the HTTP API. No provider discovery, no project authorization |
| Audit, collaboration, queue, outbox | File-backed, with local locks, atomic writes, stale-lock recovery and fenced worker updates | Local guarantees only, not distributed coordination |
| Database | `src/in-memory-database.js` | Lost on restart |

`src/production-infrastructure.js` re-exports these for compatibility. Its name does not mean production infrastructure is deployed.

## 2. Principles

- The core depends on ports, not vendors. Each deployment picks an adapter through configuration.
- Local adapters stay for development and tests. Production adapters are added without changing domain code.
- Deny by default. Fail closed for protected mutations.
- Never claim production durability from a file or in-memory adapter.
- Keep v1 behavior: humans approve, agents propose, repository content is untrusted, secrets are redacted.

## 3. Workstreams

Each workstream lists required behavior and the tests that accept it.

### 3.1 Managed database

Required:
- Store projects, revisions, items, links, change sets, findings, audit records, idempotency keys, outbox rows and job state.
- Relational database with transactions, foreign keys, unique constraints and migrations.
- `tenant_id` and `project_id` on every tenant-owned row. Application authorization plus row-level security where supported.
- UTC timestamps, stable IDs, optimistic concurrency, soft delete where retention needs history.
- Encryption in transit and at rest. Automatic backups with a documented recovery point (RPO) and recovery time (RTO).
- A `.spec/` export and import path, so a team can move between the Git store and the database.

Accepted when:
- Migrations run up and down on a disposable database.
- A restart loses no committed data.
- Two concurrent writers cannot commit the same revision.
- A restore test meets the documented RPO and RTO.
- Indexes exist for tenant, project, revision, status and created time.
- Database credentials come from the secret manager with least privilege.

### 3.2 Identity and authorization

Required:
- OIDC/OAuth2 with configurable issuer, audience and discovery document. Wire in the existing `src/local-identity.js` verifier.
- Validate signature, issuer, audience, expiry, not-before and token type.
- Map subject, tenant, project and roles to an internal principal. This replaces the v1 per-person tokens in `.spec/agents.json`, which do not expire.
- Check authorization on every project-scoped read, write, job, provider call and export.
- Keep service identity separate from user identity. Log the decision, never the token.

Accepted when:
- Invalid, expired, wrong-audience, wrong-issuer and unsigned tokens are rejected.
- A user cannot read or write another tenant's project.
- Role changes take effect within the documented token and cache lifetime.
- Signing key rotation causes no downtime.
- Authorization tests cover every route and every mutation.

### 3.3 Secret management

Required:
- Configuration holds secret references only. Resolve them just in time through a managed provider adapter.
- Cache for a bounded time; never persist resolved values.
- Support rotation, revocation, version selection and a startup check.
- Redact values and authorization headers from logs, errors, audit records, traces and provider prompts (v1 `redactSecrets` already covers prompts and evidence).
- Fail closed when a required secret is missing.

Accepted when:
- Secret values are absent from config exports and stored records.
- Rotation needs no code change.
- Missing and revoked secrets give explicit operational errors.
- Log and error tests prove redaction.
- The runtime identity can read only its named secret paths.

### 3.4 Queue and outbox

Required:
- Commit domain state and its outbox message in one transaction.
- A dispatcher with leases, retries, backoff, dead-lettering and replay.
- Idempotency keys at enqueue and at the consumer.
- Each message carries correlation ID, tenant, project, actor, schema version and causation ID.
- Bounded payloads; large repository data stored outside the queue.
- Cancellation, visibility timeout, graceful shutdown, poison-message handling.

Accepted when:
- A crash before acknowledgement causes redelivery with no duplicate side effect.
- No message is lost between the domain commit and a dispatcher restart.
- Retry and dead-letter metrics are visible.
- Consumers reject unknown schema versions safely.

### 3.5 Distributed rate limiting

Required:
- Limits by tenant, principal, project, route, provider and job class.
- An atomic shared algorithm (token bucket or sliding window) with bounded clock skew.
- 429 with a `Retry-After` header holding the real seconds until reset, as v1 does after spec 011.
- Separate budgets for scans, provider calls and cheap reads. Concurrency limits and provider circuit breakers.
- Fail closed for protected mutations. A documented emergency mode for read-only health checks.

Accepted when:
- Limits hold across several application instances.
- Concurrent requests cannot exceed the budget.
- A limiter backend outage produces the documented fail-closed behavior.
- Metrics show allowed, rejected, queued and shed work.
- Load tests cover burst, steady state and clock skew.

### 3.6 API hardening

Required:
- Repository-root enforcement and symlink-escape rejection on every path (v1 `src/path-guard.js`).
- Timeouts and retry policy on provider calls; provider host allowlists; HTTPS only for remote providers.
- Error responses with no stack traces or internal paths.
- Synchronization requests are typed data read by trusted reducers. Never run functions from a request or a stored proposal.

Accepted when: hardening tests pass in CI and in a staging environment.

### 3.7 Observability and operations

Required: structured logs, correlation IDs, metrics, traces, health checks, explicit timeouts. Runbooks for outage, credential rotation, data restore, queue drain and incident response.

Accepted when: each runbook has been exercised once in staging and the evidence is kept.

### 3.8 Scale

v1 targets 10k-file repositories (product-scope section 8). v2 adds a 100k-file generated fixture and measures scan time, memory, graph build, incremental update and context size. Thresholds for 100k files are set after the first measured baseline, not before. v1 has no 100k fixture.

Accepted when: the 100k benchmark runs repeatably in CI with configuration metadata saved, and engineering has agreed thresholds from that baseline.

### 3.9 Security review

Required:
- Keep the [threat model](threat-model.md), data-flow diagram, asset inventory and rules of engagement current.
- Dependency, secret, static, dynamic, API, authorization and supply-chain checks in CI.
- An independent review before v2 release and after material security changes. Test path traversal, cross-tenant access, prompt injection, secret exfiltration, replay, resource exhaustion, queue duplication, audit tampering and provider compromise.
- Track each finding with severity, confidence, evidence, owner, due date, fix, regression test and retest result. See [security review runbook](security-review-runbook.md).

Release gate: no open critical or high finding without written risk acceptance; every fixed finding has a regression test; the independent retest confirms the fixes; the report and evidence are kept with the release record.

## 4. Candidate stack

These are options to evaluate, not decisions. No vendor, owner or deployment target has been chosen.

| Port | Candidate | Why it fits |
| --- | --- | --- |
| Database | Managed PostgreSQL with pooling | Transactions and constraints for revisions and audit history |
| Identity | Any OIDC provider (Entra ID, Auth0 or similar) | Standard issuer, audience, tenant and role claims |
| Secrets | A central secret store with rotation and short-lived credentials | Keeps config out of Git; rotation without redeploy |
| Queue and outbox | A durable broker with replay and dead-letter | Matches the job and collaboration contract |
| Rate limiting | Shared token bucket on a managed cache | Holds limits across instances |
| Observability | Structured logs, tracing and metrics backend | Correlates requests and audit |

Choosing the stack is the first step of phase 1 below, not an optional extra. Each choice records rationale, risk and a fallback.

## 5. Phases

| Phase | Scope | Exit |
| --- | --- | --- |
| 0. Boundary | v2 users, environment and release scope; owners named | Scope signed off; owners assigned |
| 1. Stack and contracts | Choose the stack (section 4); versioned ports for database, audit, outbox, queue, identity, secrets, rate limit; config validation; correlation IDs and redaction tests; migration tooling | Contract tests pass against the chosen adapters in a test environment; architecture review signed |
| 2. Core services | Sections 3.1 to 3.5 | Each section's acceptance tests pass |
| 3. Safety and scale | Sections 3.6 to 3.8; threat model review | Hardening and scale tests pass; threat register approved with exceptions recorded |
| 4. Launch gate | Section 3.9; release evidence pack | No open critical or high findings without signed acceptance; engineering, security and architecture approve |

## 6. Backlog

Ordered by dependency. Every item is open. Each needs production decisions, staffed owners, managed services or independent security work that a local repository cannot supply.

Foundation
1. Choose the stack (section 4) with rationale, risk and fallback per port.
2. Define versioned database, audit, outbox, queue, identity, secret and rate-limit ports.
3. Validate config for selected adapters, endpoints, timeouts, retention, limits and feature flags.
4. Add correlation IDs, structured logs, metrics, tracing fields and redaction tests.
5. Add migration tooling, test seed data and disposable integration environments.

Database
6. Project and revision repository with transactions and optimistic concurrency.
7. Item, link, change set, finding, idempotency, audit, outbox and job tables.
8. Tenant and project indexes, retention jobs, backup policy, restore test, migration checks.
9. `.spec/` import and export against the database.

Identity
10. Wire `src/local-identity.js` to the chosen OIDC provider with discovery and key rotation.
11. Principal and project-role mapping with deny-by-default policy.
12. Authorization tests on every route and background job.
13. Token-cache expiry, service identity and incident runbook.

Secrets
14. Managed secret adapter and reference-only config schema.
15. Bounded cache, version selection, rotation, revocation, startup check.
16. Remove direct provider-token reads from application code; test missing-secret behavior.

Queue and outbox
17. Transactional outbox writes and a lease-based dispatcher.
18. Workers for scans, provider calls, sync and benchmarks.
19. Retries, backoff, dead-letter, cancellation, graceful shutdown, replay.
20. Idempotent consumers, schema-version checks, crash and restart tests.

Rate limiting
21. Atomic shared-store limiter keyed by tenant, principal, route and job class.
22. Concurrency budgets, provider circuit breakers, 429 with `Retry-After`.
23. Multi-instance burst and failure tests; publish limits and dashboards.

Scale
24. 100k-file fixture, baseline run, agreed thresholds.

Security
25. Expand security regression tests; dependency, secret, static and dynamic checks.
26. Freeze a release candidate with threat model, data flows, test tenant and rules of engagement.
27. Independent review and penetration test.
28. Fix findings, add regression tests, retest, record accepted residual risk.

## 7. Release gates

- Unit, integration, contract, migration, authorization, resilience, load and browser tests pass.
- Restore, secret rotation, key rollover, queue redelivery, limiter failover and audit verification each have evidence.
- No critical or high security finding without signed risk acceptance.
- Runbooks exist for outage, credential rotation, restore, queue drain and incident response.

## 8. Corrections made in the merge

- The old docs said 429 responses send `Retry-After`. The code sends a fixed JSON `retryAfterSeconds: 60` and no header. Section 1 states this; v1 spec 011 fixes it.
- `DistributedRateLimiter` and `VaultSecretProvider` are local adapters with misleading names. Section 1 says what they are.
- The launch plan made deployment design a must-have (§2.9) and stack selection a nice-to-have (§3.5). They are the same decision. It is now backlog item 1 and phase 1.
- The launch plan asked for "measured thresholds" on 100k-file repositories. No 100k fixture or threshold exists. Section 3.8 sets thresholds after a baseline.
- The old docs spoke of "proposals" with status `pending-review`. v2 uses the v1 item lifecycle and change sets from product-scope section 6.
