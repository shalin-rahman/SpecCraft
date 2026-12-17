# Security policy

## Supported versions

SpecCraft is pre-release (0.x). Only the latest commit on `main` gets security fixes.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Don't open a public issue or pull request for a suspected vulnerability.

Include:

- the affected command, route or MCP tool, and the commit you tested
- steps to reproduce, or a proof of concept
- the impact you expect, for example path traversal outside the repository root, secret exposure in context output, or an agent approving its own proposal

You should get a first reply within 7 days.

## Scope

SpecCraft runs locally. Its file-backed audit, queue and identity adapters are reference implementations, not a hardened production deployment. Reports about the boundaries that local use does depend on are in scope:

- scanned repository code being executed
- reads or writes outside the repository root
- secrets leaking into logs, findings or context packages
- bypassing the human-only approval rules or the HTTP token checks
- tampering with the audit hash chain without `speccraft doctor` detecting it

Background: [threat model](docs/threat-model.md) and [security review runbook](docs/security-review-runbook.md).
