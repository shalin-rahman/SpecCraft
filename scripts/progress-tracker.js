import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Order inside the v1 group is the build order from product-scope.md decision D-22.
export const SPECS = [
  { id: "001", dir: "001-runtime-security", group: "hardening", name: "Runtime security", summary: "Secured the local reference runtime", deps: [] },
  { id: "002", dir: "002-graph-correctness", group: "hardening", name: "Graph correctness", summary: "Correct graph and project observations", deps: [] },
  { id: "003", dir: "003-secure-scan-roots", group: "hardening", name: "Secure scan roots", summary: "Repository root checks and identity setup", deps: [] },
  { id: "004", dir: "004-resolve-import-identities", group: "hardening", name: "Import identities", summary: "Resolve relative imports to repository files", deps: [] },
  { id: "005", dir: "005-fence-file-queue", group: "hardening", name: "Fence file queue", summary: "Fenced file-backed queue work", deps: [] },
  { id: "006", dir: "006-harden-file-stores", group: "hardening", name: "Harden file stores", summary: "Safer file-backed store writes", deps: [] },
  { id: "007", dir: "007-split-local-infrastructure", group: "hardening", name: "Split local infrastructure", summary: "Split local adapters by boundary", deps: [] },
  { id: "008", dir: "008-spec-store", group: "v1", name: "`.spec/` store", summary: "One JSON file per item, link and change set under `.spec/`; byte-stable output; hash-chained audit log", deps: [] },
  { id: "009", dir: "009-item-lifecycle", group: "v1", name: "Item lifecycle", summary: "`src/spec-service.js`: lifecycle, actor rules, agent permissions, change sets, reviews, evidence capture, `dryRun`, `idempotencyKey`", deps: ["008"] },
  { id: "010", dir: "010-cli", group: "v1", name: "CLI", summary: "`speccraft` command, actor resolution, exit codes, HTTP actor tokens", deps: ["008", "009"] },
  { id: "012", dir: "012-spec-review-findings", group: "v1", name: "Review findings", summary: "Deterministic review engine; `FIND` items with fingerprints that reopen or close on repeat runs", deps: ["008", "009"] },
  { id: "013", dir: "013-brownfield-candidates", group: "v1", name: "Brownfield candidates", summary: "`reverse` creates candidates with evidence; skips covered code and rejected items; reruns write nothing", deps: ["008", "009", "010"] },
  { id: "014", dir: "014-spec-vs-code", group: "v1", name: "Spec vs code", summary: "`verify` and `sync`; `buildSpecGraph`; requirement-to-code and requirement-to-test links", deps: ["008", "009", "012", "013"] },
  { id: "016", dir: "016-impact-incremental-sync", group: "v1", name: "Impact and incremental sync", summary: "Impact and trace over items and links; scan cache for incremental sync", deps: ["009", "014"] },
  { id: "015", dir: "015-context-compiler", group: "v1", name: "Context compiler", summary: "Token-budgeted context package with redaction; replaces the substring search for CLI and MCP", deps: ["008", "009", "010", "014", "016"] },
  { id: "011", dir: "011-mcp-http-adapters", group: "v1", name: "MCP and HTTP adapters", summary: "MCP server on stdio and rebuilt HTTP API; both call only the service", deps: ["008", "009", "012", "013", "014", "015", "016"] },
  { id: "017", dir: "017-speckit-agent-interop", group: "v1", name: "Spec Kit interop", summary: "`export --target speckit`, import, and agent instruction files; no Spec Kit install needed", deps: ["008", "009", "010", "011"] },
  { id: "018", dir: "018-web-review-ui", group: "v1", name: "Web review UI", summary: "Review queue at `/ui/`: approve or reject with rationale, impact and context views", deps: ["011", "012", "015", "016"] },
  {
    id: "019", dir: "019-release-quality-gates", group: "v1", parallel: true, name: "Release and quality gates",
    summary: "`npx speccraft` package, CI, benchmarks, quality scoring, release docs", deps: ["010"],
    phases: [
      { heading: "Phase 1", label: "1. Package", depsLabel: "010 (needs `src/cli.js`)", deps: ["010"] },
      { heading: "Phase 2", label: "2. CI", depsLabel: "010", deps: ["010"] },
      { heading: "Phase 3", label: "3. Performance benchmarks", depsLabel: "011 to 016", deps: ["011", "012", "013", "014", "015", "016"] },
      { heading: "Phase 4", label: "4. Quality scoring", depsLabel: "011 to 016", deps: ["011", "012", "013", "014", "015", "016"] },
      { heading: "Phase 5", label: "5. Release docs", depsLabel: "phases 1 to 4", deps: [], afterPhases: true },
      { heading: "Phase 6", label: "6. Converge", depsLabel: "all earlier phases", deps: [], afterPhases: true }
    ]
  }
];

const CHECKBOX = /^\s*- \[([ xX])\]/;
// An open task handed to a later spec under product-scope.md decision D-34, e.g. "**Deferred to spec 011 (D-34).**".
const DEFERRED = /\bdeferred to spec \d{3}/i;

export function countTasks(text) {
  let done = 0;
  let total = 0;
  let deferred = 0;
  for (const line of text.split(/\r?\n/)) {
    const match = CHECKBOX.exec(line);
    if (!match) continue;
    total += 1;
    if (match[1] !== " ") done += 1;
    else if (DEFERRED.test(line)) deferred += 1;
  }
  return { done, total, deferred };
}

export function countPhases(text) {
  const sections = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^## (.+)/.exec(line);
    if (heading) {
      current = { title: heading[1].trim(), done: 0, total: 0 };
      sections.push(current);
      continue;
    }
    const match = CHECKBOX.exec(line);
    if (!match || !current) continue;
    current.total += 1;
    if (match[1] !== " ") current.done += 1;
    else if (DEFERRED.test(line)) current.deferred = (current.deferred ?? 0) + 1;
  }
  return sections;
}

// Complete when every task is done or deferred to a later spec; deferred tasks do not block dependents.
export function isComplete(counts) {
  return counts.total > 0 && counts.done + (counts.deferred ?? 0) === counts.total;
}

export function workStatus(counts, depsMet) {
  if (isComplete(counts)) return counts.deferred ? `Done, ${counts.deferred} deferred` : "Done";
  if (counts.done > 0) return "In progress";
  if (counts.total === 0) return "No tasks";
  return depsMet ? "Ready" : "Blocked";
}

// Drops an edge a -> b when b already reaches a through another of its dependencies.
export function reduceEdges(specs) {
  const depsById = new Map(specs.map((spec) => [spec.id, spec.deps]));
  const reaches = (from, target, seen = new Set()) => {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (depsById.get(from) ?? []).some((dep) => reaches(dep, target, seen));
  };
  const edges = [];
  for (const spec of specs) {
    for (const dep of spec.deps) {
      const indirect = spec.deps.some((other) => other !== dep && reaches(other, dep));
      if (!indirect) edges.push([dep, spec.id]);
    }
  }
  return edges;
}

function percent(done, total) {
  return total === 0 ? 0 : Math.round((done / total) * 100);
}

function taskCell(counts) {
  return `${counts.done} / ${counts.total}${counts.deferred ? ` (${counts.deferred} deferred)` : ""}`;
}

function specLink(spec, label) {
  return `[${spec.id} ${label}](../specs/${spec.dir}/tasks.md)`;
}

export function buildTracker(specs, countsById, phaseSectionsById, date) {
  const doneIds = new Set(specs.filter((spec) => isComplete(countsById.get(spec.id))).map((spec) => spec.id));
  const statusOf = (spec) => workStatus(countsById.get(spec.id), spec.deps.every((dep) => doneIds.has(dep)));

  const groupRow = (label, group) => {
    const done = group.filter((spec) => doneIds.has(spec.id)).length;
    const tasksDone = group.reduce((sum, spec) => sum + countsById.get(spec.id).done, 0);
    const tasksTotal = group.reduce((sum, spec) => sum + countsById.get(spec.id).total, 0);
    return `| ${label} | ${done} of ${group.length} | ${tasksDone} of ${tasksTotal} | ${percent(tasksDone, tasksTotal)}% |`;
  };

  const hardening = specs.filter((spec) => spec.group === "hardening");
  const v1 = specs.filter((spec) => spec.group === "v1");
  const next = v1.find((spec) => !spec.parallel && statusOf(spec) === "Ready");
  const nextLine = next
    ? `Next up: **${next.id} ${next.name}**. Its dependencies are done.`
    : v1.every((spec) => doneIds.has(spec.id))
      ? "All v1 specs are done."
      : "No v1 spec is ready to start. Finish the ones in progress first.";

  const lines = [
    "# Progress tracker",
    "",
    `Generated on ${date} by \`npm run progress\` from the checkboxes in each \`specs/<NNN>-*/tasks.md\`. Do not edit this file by hand. Summaries and dependencies live in \`scripts/progress-tracker.js\`.`,
    "",
    "## Overall progress",
    "",
    "| Scope | Specs done | Tasks done | Progress |",
    "|---|---|---|---|",
    groupRow("Hardening (001 to 007)", hardening),
    groupRow("v1 product (008 to 019)", v1),
    groupRow("All specs", specs),
    "",
    nextLine,
    "",
    "## v1 specs in build order",
    "",
    "Build order comes from [product scope](product-scope.md) decision D-22, the agreed build order. Spec 019 runs alongside the others.",
    "",
    "Status values: **Done**, **Done, N deferred** (every other task is done; N tasks wait on a later spec under decision D-34 and count as not done in the totals), **In progress**, **Ready** (all dependencies done), **Blocked** (waiting on a dependency).",
    "",
    "| # | Spec | What it delivers | Depends on | Tasks | Status |",
    "|---|---|---|---|---|---|"
  ];

  let position = 0;
  for (const spec of v1) {
    const counts = countsById.get(spec.id);
    const order = spec.parallel ? "—" : String(++position);
    const deps = spec.phases ? "see phases below" : spec.deps.join(", ") || "none";
    lines.push(`| ${order} | ${specLink(spec, spec.name)} | ${spec.summary} | ${deps} | ${taskCell(counts)} | ${statusOf(spec)} |`);
  }

  for (const spec of v1.filter((item) => item.phases)) {
    const sections = phaseSectionsById.get(spec.id) ?? [];
    lines.push("", `### Spec ${spec.id} phases`, "", "| Phase | Depends on | Tasks | Status |", "|---|---|---|---|");
    let earlierDone = true;
    for (const phase of spec.phases) {
      const section = sections.find((item) => item.title.startsWith(phase.heading)) ?? { done: 0, total: 0 };
      const depsMet = phase.deps.every((dep) => doneIds.has(dep)) && (!phase.afterPhases || earlierDone);
      lines.push(`| ${phase.label} | ${phase.depsLabel} | ${section.done} / ${section.total} | ${workStatus(section, depsMet)} |`);
      earlierDone = earlierDone && isComplete(section);
    }
  }

  lines.push("", "## Dependency graph", "", "```mermaid", "graph LR");
  for (const [from, to] of reduceEdges(v1)) lines.push(`  ${from} --> ${to}`);
  lines.push(
    "```",
    "",
    "The graph leaves out a link when a longer path already covers it. The table above lists every dependency.",
    "",
    "## Hardening specs",
    "",
    "| Spec | What it delivered | Tasks | Status |",
    "|---|---|---|---|"
  );
  for (const spec of hardening) {
    const counts = countsById.get(spec.id);
    lines.push(`| ${specLink(spec, spec.name)} | ${spec.summary} | ${counts.done} / ${counts.total} | ${statusOf(spec)} |`);
  }
  lines.push(
    "",
    "## Updating this file",
    "",
    "Run `npm run progress` after you tick tasks in a `tasks.md`, and commit the result with the task change. When you add a spec folder, add a row for it to `SPECS` in `scripts/progress-tracker.js`; the script warns about folders it does not know. When decision D-34 hands an open task to a later spec, leave it unticked and end its line with `**Deferred to spec NNN (D-34).**`; tick it when that spec does the work.",
    ""
  );
  return lines.join("\n");
}

async function readTasks(specsDir, spec) {
  try {
    return await readFile(path.join(specsDir, spec.dir, "tasks.md"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

export async function main(rootDir, date = new Date().toLocaleDateString("en-CA")) {
  const specsDir = path.join(rootDir, "specs");
  const known = new Set(SPECS.map((spec) => spec.dir));
  const folders = (await readdir(specsDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const unknown = folders.filter((name) => /^\d{3}-/.test(name) && !known.has(name));

  const countsById = new Map();
  const phaseSectionsById = new Map();
  for (const spec of SPECS) {
    const text = await readTasks(specsDir, spec);
    countsById.set(spec.id, countTasks(text));
    if (spec.phases) phaseSectionsById.set(spec.id, countPhases(text));
  }

  const output = path.join(rootDir, "docs", "progress-tracker.md");
  await writeFile(output, buildTracker(SPECS, countsById, phaseSectionsById, date), "utf8");
  return { output, unknown, countsById };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { output, unknown } = await main(rootDir);
  console.log(`Updated ${path.relative(rootDir, output)}`);
  for (const name of unknown) console.warn(`Warning: specs/${name} is not in SPECS and was left out`);
}
