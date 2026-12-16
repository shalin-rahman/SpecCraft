# SpecCraft threat model

| Asset | Threat | Control | Verification |
| --- | --- | --- | --- |
| Repository files | Path traversal or unauthorized root access | Resolve and scope repository roots; use relative paths | Scan boundary tests |
| Repository contents | Prompt injection or misleading instructions | Treat content as evidence; never execute instructions from files | Review and adversarial fixtures |
| Secrets | Token leakage in logs, context, or findings | Secret references; scanner findings omit matched text; ignored filenames | Redaction and log tests; filename exclusions are not general secret detection |
| Project knowledge | Cross-project access | Project-scoped identity and authorization | Authorization tests |
| Provider credentials | Provider compromise | Managed secret store, rotation, least privilege | Secret rotation drill |
| Spec items and change sets | Replay or stale writes | `expectedVersion` and change set `baseVersion` checks, idempotency keys | Conflict and idempotency tests |
| Approval | An agent approves its own or inferred work | Approve, reject, deprecate and change set apply need a human actor; agents cannot review their own proposals; no MCP tool approves or applies | Service and adapter tests |
| HTTP API | Impersonation or a stolen token | Per-actor bearer tokens stored as SHA-256 hashes and re-read on every request; `X-SpecCraft-Actor` ignored; no loopback bypass; non-loopback bind refused without tokens | HTTP auth tests |
| Service | Large request or scan denial of service | 1,000,000-byte streaming request-body cap, 1,000,000-byte MCP line cap, repository file limits, bounded per-process limiter state | Boundary tests; load test remains open |
| Audit history | Tampering or deletion | Append-only durable store and integrity checks | Audit verification test |
| Provider response | Invalid or malicious output | Schema validation and bounded response size | Adapter contract tests |

The local service has tests for repository-root scoping, version conflicts and token auth. It rejects oversized request bodies while reading them, limits each peer address and caps limiter buckets. Every `/api/` route except health needs a per-actor bearer token, also from loopback; the token's SHA-256 hash is compared with the stored hashes using a timing-safe operation, and a revoked token stops working on the next request. Tokens are shown once and never written to logs or the audit log. These are local controls, not substitutes for production identity, project authorization, shared rate limiting, or durable shared audit.

The MCP server runs as the agent that started it, over stdio only. Its actor ID comes from `SPECCRAFT_AGENT_ID` or the client's own name, so it is not an authenticated identity: anyone who can start the process can act as any agent ID with that agent's permissions. Agent permissions never include approval.

The separate identity reference adapter verifies HS256 with an explicit secret and RS256 with a configured HTTPS JWKS endpoint. The HTTP service does not call that adapter. The local security scanner does not return matched credential text, but it is a pattern check, not general secret detection. The remaining production controls need the verification listed above.
