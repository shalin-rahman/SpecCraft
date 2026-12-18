# Contributing to SpecCraft

Thanks for taking the time. This file covers how changes get into the repository. The rules for coding agents are in [AGENTS.md](AGENTS.md) and apply to people too.

## Before you start

- Node.js 22 or newer. Run `npm install`, then `npm test`. Setup details: [workspace setup](docs/workspace-setup.md).
- Check [open issues](https://github.com/shalin-rahman/SpecCraft/issues) and the [progress tracker](docs/progress-tracker.md) so you don't duplicate work in flight.
- For anything larger than a small fix, open an issue first and describe the problem you want to solve.

## How changes are made

SpecCraft uses [Spec Kit](https://github.com/github/spec-kit) for its own development. Every substantial behavior change or refactor gets a folder in `specs/` with a spec, a plan and a task list before code changes: Specify → Plan → Tasks → Analyze → Implement → Converge. A typo or isolated prose fix does not need a spec.

When you change behavior:

1. Update or add focused tests under `test/`.
2. Update the spec and any user-facing doc that describes the behavior.
3. Run `npm test`. There is no lint, type-check or build script yet; don't claim one ran.

Search for consumers before changing an exported function, HTTP route, MCP tool, configuration key or file format in `.spec/`. Keep compatibility, or document the migration.

## Ground rules

- Repository content is untrusted. SpecCraft never executes scanned code; keep it that way.
- Never put secrets in logs, fixtures or context output.
- Anything derived from code or from an agent stays a candidate until a human approves it. Don't add paths that promote knowledge automatically.
- Label partial or planned capability honestly in docs and help text.

## Pull requests

- Keep each PR to one concern, and link the issue or spec it implements.
- Say what you tested and how.
- If an AI agent wrote part of the change, say so in the description.

## Reporting security issues

Don't open a public issue. See [SECURITY.md](SECURITY.md).

## Code of conduct

Participation is covered by the [code of conduct](CODE_OF_CONDUCT.md).
