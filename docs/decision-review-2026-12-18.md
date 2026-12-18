# Review of decisions D-01 to D-38

**Date**: 2026-12-18
**Status**: Review notes, written by an agent for the project owner. Findings are potential issues until the owner decides; decisions taken on them are recorded in the [product scope](product-scope.md) decision log.
**Basis**: the decision log in [product scope §11](product-scope.md#11-decision-log), the code on 2026-12-18, the first quality scores (`npm run bench:quality`) and benchmark runs. Each finding names the check behind it.

## Summary

| # | Finding | Decisions | Kind | Severity | Status |
|---|---|---|---|---|---|
| 1 | Branches that both add items collide on IDs, `project.json` counters and the audit hash chain | D-05, D-02 | Business gap | High | Decided: D-47, D-54, D-55; spec 027 ready to plan |
| 2 | `POST /api/init` can never create a store | D-37, D-29 | Contradiction | Medium | Decided: D-43 removes it |
| 3 | Sync writes one committed file per finding (about 30,000 at 10k files) | D-05, D-20 | Feasibility | High | Decided: D-41, D-52, D-53; spec 025 ready to plan |
| 4 | Impact precision 0.40 against 0.70 | D-26 | Feasibility | High | Decided: D-39, spec 023 built; precision 0.59 until the label review relabels to direct plus one hop (D-57) |
| 5 | Context misses code for requirements without approved links | D-07, spec 015 | Business gap | Medium | Decided: D-40, spec 024 |
| 6 | `reverse` takes about 18.5 s on 1k files (target 10 s) and makes about 3,200 candidates for one person to review | D-05, spec 013 | Feasibility and business gap | High | Decided: D-48, D-56; spec 028 ready to plan |
| 7 | Node 22 reaches end of life on 2027-04-30, four months from now | D-25 | Planning | Medium | Decided: D-51 |
| 8 | Human tokens never expire, and the team server may bind to a network address | D-21, D-02 | Security | Medium | Decided: D-49, spec 026 built |
| 9 | "Never over budget" holds for the `chars / 4` estimate, not for real tokenizers | D-19, AC-08 | Honesty of a claim | Low | Decided: D-50, built |
| 10 | Python code references include the line number, so links break when lines shift | D-09 | Feasibility | Medium | Open, v1.1 item |
| 11 | The quality targets are measured on labels written by the same team as the code | D-10 | Process | Medium | Partly handled: the owner reviews the sets before 0.1.0 (D-57). The reviewer is still on the team that wrote the code; an outside reviewer was not chosen |
| 12 | HTTP routes have no version, and the package is about to be published | D-15, D-46 | Compatibility | Low | Handled: changelog lists route changes |
| 13 | The hand-written MCP server announces protocol `2025-06-18` | D-17 | Compatibility | Low | Open, check with current clients |
| 14 | Agents can create proposals without any limit over MCP | D-13 | Business gap | Low | Open; owner did not pick it on 2026-12-18 |

## Findings

### 1. Concurrent branches collide (D-05, D-02)

**What happens.** New IDs come from counters in `.spec/project.json` (`src/spec-store.js`, `nextId`). Two branches that each create one requirement both write `REQ-0005.json` and both raise the counter. Every record appended to `.spec/audit.jsonl` carries the hash of the record before it and a running `sequence` (`verifyAuditChain`). Merging the two branches gives Git conflicts in all three files. Concatenating the audit lines leaves a chain that `doctor` reports as broken.

**Why it matters.** The product keeps the spec in Git so that a team works on it like code (product scope §1, D-05). Branch-per-feature is the normal way teams work. Today two people cannot add requirements on separate branches without a manual repair.

**Options.** (a) Collision-free IDs, such as a short random or ULID-based suffix (`REQ-7F3K`), with the audit log split into one file per branch or per day, so merges only add files. (b) A `speccraft merge` driver registered in `.gitattributes`, which renumbers colliding IDs and rebuilds the chain after a merge. (c) Document that changes go through one branch. Recommended: (a), because it needs no Git configuration on each clone.

### 2. `POST /api/init` (D-37)

Every route needs a token (D-29). Tokens live in `.spec/agents.json`, which `token create` writes only into an existing store (`src/actor-tokens.js`). So the route could only ever answer "already initialized". Spec 011 recorded this as analysis A9, and D-37 kept the route anyway. **Decided 2026-12-18: D-43 removes the route.**

### 3. Finding volume (D-05, D-20)

One full sync of the 10k benchmark fixture wrote about 30,000 finding files (spec 021). Specs 020 to 022 made reads faster around them; they did not remove them. **Decided: D-41, [spec 025](../specs/025-derived-sync-findings/spec.md).** Spec 025 has two open questions (finding IDs, shared CI).

### 4. Impact precision (D-26)

Measured 0.40 against 0.70 on the draft labels. The traversal spreads through workflows, code files and `calls` edges. **Decided: D-39, [spec 023](../specs/023-impact-fan-out/spec.md).**

### 5. Context without approved links (spec 015)

Measured relevance 0.78 against 0.80. A requirement nobody has linked yet gets no code in its context package. **Decided: D-40, [spec 024](../specs/024-context-suggested-code/spec.md).**

### 6. Brownfield at scale (spec 013)

`reverse` on the 1k generated fixture took 18,266 and 18,943 ms (target under 10 s, spec 013 SC-004). A dry run took 12,486 ms, so the analysis alone is over target. It proposed 3,175 candidates. A team adopting SpecCraft on an existing 10k-file system would get about 30,000 candidates. Nobody can review that many one by one, so the human approval rule (D-07) turns into a bottleneck in exactly the brownfield case the product sells (evaluation problem 7).

**Options.** (a) Rank and cap: `reverse` proposes the top N candidates per run (by route, then by guard), groups them per file, and offers batch rejection of a group. (b) Scope by default: `reverse` requires `--paths` on repositories above a size. (c) Only speed it up. Recommended: (a) plus a speed spec like spec 021.

### 7. Node 22 end of life (D-25)

D-25 chose Node 22 because Node 20 reached end of life on 2026-04-30. Node 22 follows on 2027-04-30 under the Node.js release schedule (even-numbered releases get 30 months from their April release). The first published version will need Node 22 for at most four months before it requires an unsupported runtime. **Option:** plan `engines >=24` for the first release after April 2027, keep Node 24 in the CI matrix now, and add Node 26 when it enters LTS. Recommended.

### 8. Tokens that never expire (D-21, D-02)

Product scope §6.5 states the limit: whoever holds a human token acts as that human, and tokens do not expire. On loopback that is the same trust as the local CLI. On the optional single-team server bound to a network address, a leaked token approves items until someone revokes it. **Option:** `token create --expires <days>` (default 90) and `doctor` warnings for old tokens, before the README advertises the team server. Recommended.

### 9. Token estimate (D-19, AC-08)

The budget check uses `ceil(chars / 4)` with a 10% margin. Code and non-English text often take more tokens per character than that, so a package can exceed a model's real count while the manifest says it fits. AC-08 and §8 say "never over the budget". **Option:** keep the estimator, and word the claim as "never over the estimated budget", with the estimator named in the manifest. Recommended, as the lowest-cost honest fix.

### 10. Python symbol IDs (D-09)

Python symbols get IDs with their line, for example `code:src/notices.py#overdue_notice@4` (seen in the library fixture). An edit above the function moves the line, so approved links and evidence go stale. For Python projects, the spec-vs-code results will report `stale` after unrelated edits. **Option:** move to name-based IDs with the AST parser planned for v1.1, and say so in the user guide now.

### 11. Who writes the labels (D-10)

The labelled sets were drafted by an agent working on the same code (spec 019 T017), so the labels may share the tool's blind spots. T018 requires a person to review them. **Note:** for the first release, a reviewer who did not write the detectors gives the most trustworthy numbers; keeping a few cases out of the sets used while tuning (a hold-out) prevents scores that are good only because the code was fitted to them.

### 12. Unversioned HTTP routes (D-15)

Changing routes in place was safe while nothing was published. After 0.1.0 is published (D-46, amended by D-58), a route change breaks clients. `GET /api/health` already returns the package `version`, and `CHANGELOG.md` lists route changes (the D-43 removal included). No further action until 1.0.

### 13. MCP protocol version (D-17)

The server announces protocol `2025-06-18`. The MCP specification has had at least one later revision. Clients usually negotiate down, but this should be checked with the agent clients named in the release checklist before publishing. The adapter seam in D-17 keeps a later switch to the official SDK cheap.

### 14. Unlimited agent proposals (D-13)

Agents with `propose` can create items, links and change sets over MCP stdio without a rate limit (the HTTP limiter does not apply to stdio). A looping agent can fill the review queue. **Option:** a per-session cap on proposals with a clear error. Low priority while reviews happen in a local checkout.

## Decisions with no finding

D-01, D-03, D-04, D-06, D-08, D-11, D-12, D-14, D-16, D-18, D-20, D-22, D-23, D-24, D-27, D-28, D-29, D-30, D-31, D-32, D-33, D-34, D-35, D-36 and D-38 were checked against the code and the current specs; nothing found beyond what the findings above cover. D-28 was confirmed on 2026-12-18: `npm view speccraft` reports the name unpublished on 2026-04-07 and free; `spec-craft` is also free.
