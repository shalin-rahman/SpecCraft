// `npm run bench:quality [-- --release] [-- --set <name>]` scores the labelled sets in benchmarks/labelled/
// against the product scope §8 quality targets (spec 019, data-model.md "Scoring rules"). It prints one
// line per set and per gate, writes benchmarks/results/quality-<date>.json, and exits 1 when a gate fails.
// With --release it also exits 1 when any set is not marked reviewed by a person.
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { cpus, platform, tmpdir, totalmem } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateLabels } from "../src/benchmark.js";
import { createSpecService } from "../src/spec-service.js";
import { stableStringify } from "../src/stable-json.js";
import { adapters, METRIC_OF } from "./adapters.js";
import { buildFixtureStore, FIXTURE_OWNER, readStoreDescription } from "./fixture-store.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const LABELLED = fileURLToPath(new URL("./labelled/", import.meta.url));
const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));
const BENCH_AGENT = Object.freeze({ id: "speccraft-quality-bench", kind: "agent" });

export const MIN_CASES = Object.freeze({
  ambiguity: 20, incompleteness: 15, contradiction: 20, "req-to-impl": 15, "req-to-test": 15,
  "change-impact": 20, brownfield: 30, "context-relevance": 20
});
const FINDING_SETS = ["ambiguity", "incompleteness", "contradiction"];
const REVIEW_STATUSES = ["draft", "reviewed"];

// ---------- schema ----------

const isText = (value) => typeof value === "string" && value.trim().length > 0;
const isTextList = (value) => Array.isArray(value) && value.every(isText);

// Returns a list of problems; an empty list means the set is valid.
export function checkSet(set) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (!set || typeof set !== "object" || Array.isArray(set)) return ["set must be an object"];
  if (set.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (!Object.hasOwn(METRIC_OF, set.problem)) fail(`problem must be one of: ${Object.keys(METRIC_OF).join(", ")}`);
  else if (set.metric !== METRIC_OF[set.problem]) fail(`metric must be ${METRIC_OF[set.problem]} for ${set.problem}`);
  if (!isText(set.description)) fail("description must be a non-empty string");
  if (set.fixture !== null && !isText(set.fixture)) fail("fixture must be a path or null");
  if (!REVIEW_STATUSES.includes(set.reviewStatus)) fail(`reviewStatus must be one of: ${REVIEW_STATUSES.join(", ")}`);
  if (set.reviewStatus === "reviewed") {
    if (!isText(set.reviewedBy)) fail("reviewedBy must name the person who reviewed the set");
    if (!isText(set.reviewedAt) || Number.isNaN(Date.parse(set.reviewedAt))) fail("reviewedAt must be a date");
  } else if (set.reviewedBy !== null || set.reviewedAt !== null) {
    fail("reviewedBy and reviewedAt must be null until a person reviews the set");
  }
  if (!Array.isArray(set.cases)) return [...errors, "cases must be an array"];
  const minimum = MIN_CASES[set.problem] ?? 1;
  if (set.cases.length < minimum) fail(`needs at least ${minimum} cases, has ${set.cases.length}`);
  const ids = new Set();
  for (const [index, entry] of set.cases.entries()) {
    const where = `cases[${index}]`;
    if (!isText(entry?.id)) fail(`${where}.id must be a non-empty string`);
    else if (ids.has(entry.id)) fail(`${where}.id ${entry.id} is not unique`);
    else ids.add(entry.id);
    if (entry?.input !== undefined && (typeof entry.input !== "object" || entry.input === null || Array.isArray(entry.input))) fail(`${where}.input must be an object`);
    if (Object.hasOwn(entry ?? {}, "fixture") && entry.fixture !== null && !isText(entry.fixture)) fail(`${where}.fixture must be a path or null`);
    if (entry?.store !== undefined && !["fixture", "none"].includes(entry.store)) fail(`${where}.store must be fixture or none`);
    if (entry?.files !== undefined) {
      const files = entry.files;
      if (typeof files !== "object" || files === null || Array.isArray(files)) fail(`${where}.files must be an object of path to text`);
      else for (const [path, text] of Object.entries(files)) {
        if (isAbsolute(path) || normalize(path).startsWith("..")) fail(`${where}.files path ${path} must stay inside the fixture`);
        if (typeof text !== "string") fail(`${where}.files ${path} must be text`);
      }
    }
    if (set.metric === "context") {
      if (!isTextList(entry?.expected?.mustInclude) || !isTextList(entry?.expected?.irrelevant)) {
        fail(`${where}.expected must have mustInclude and irrelevant lists`);
      }
    } else if (!isTextList(entry?.expected)) {
      fail(`${where}.expected must be a list of label keys`);
    }
  }
  return errors;
}

// ---------- running one case ----------

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export const fixtureOf = (set, entry) => (Object.hasOwn(entry, "fixture") ? entry.fixture : set.fixture);

// Copies the fixture into a temporary folder, adds the case's files, builds or creates the store,
// and runs the set's adapter there. Scanned code is read, never executed.
export async function runCase(set, entry) {
  const fixture = fixtureOf(set, entry);
  const dir = await mkdtemp(join(tmpdir(), "speccraft-quality-"));
  try {
    if (fixture) await cp(resolve(REPO, fixture), dir, { recursive: true });
    for (const [path, text] of Object.entries(entry.files ?? {})) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    const description = await readStoreDescription(dir);
    if (description) {
      await rm(join(dir, "store.json"));
      if ((entry.store ?? set.store ?? "fixture") === "fixture") await buildFixtureStore(dir, description);
    }
    if (!(await exists(join(dir, ".spec", "project.json")))) {
      await createSpecService({ root: dir, actor: FIXTURE_OWNER }).init({ name: "quality-bench" });
    }
    return await adapters[set.problem](createSpecService({ root: dir, actor: BENCH_AGENT }), entry);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------- scoring ----------

const ratio = (numerator, denominator) => (denominator > 0 ? numerator / denominator : null);

export function scoreCase(metric, expected, actual) {
  const produced = [...new Set(actual)];
  if (metric === "context") {
    const must = new Set(expected.mustInclude);
    const irrelevant = new Set(expected.irrelevant);
    return {
      included: produced.length,
      mustInclude: must.size,
      relevantIncluded: produced.filter((key) => must.has(key)).length,
      irrelevantIncluded: produced.filter((key) => irrelevant.has(key)).length,
      missing: [...must].filter((key) => !produced.includes(key)),
      unexpected: produced.filter((key) => irrelevant.has(key))
    };
  }
  const { truePositive, falsePositive, falseNegative } = evaluateLabels(expected, produced);
  return {
    truePositive, falsePositive, falseNegative,
    missing: expected.filter((key) => !produced.includes(key)),
    unexpected: produced.filter((key) => !expected.includes(key))
  };
}

function sumCases(metric, cases) {
  const keys = metric === "context"
    ? ["included", "mustInclude", "relevantIncluded", "irrelevantIncluded"]
    : ["truePositive", "falsePositive", "falseNegative"];
  return Object.fromEntries(keys.map((key) => [key, cases.reduce((total, entry) => total + entry.score[key], 0)]));
}

export function summarize(metric, totals) {
  if (metric === "context") {
    return { relevance: ratio(totals.relevantIncluded, totals.mustInclude), falseInclusion: ratio(totals.irrelevantIncluded, totals.included) };
  }
  return {
    precision: ratio(totals.truePositive, totals.truePositive + totals.falsePositive),
    recall: ratio(totals.truePositive, totals.truePositive + totals.falseNegative)
  };
}

const add = (a, b) => Object.fromEntries(Object.keys(a).map((key) => [key, a[key] + b[key]]));

// The §8 gates. A value of null (nothing produced or nothing labelled) does not meet a target.
export function gateResults(setTotals) {
  const gates = [];
  const gate = (name, sets, value, comparison, target) => {
    const pass = value !== null && (comparison === ">=" ? value >= target : value <= target);
    gates.push({ name, sets, value, target: `${comparison} ${target}`, verdict: pass ? "PASS" : "FAIL" });
  };
  const findingSets = FINDING_SETS.filter((name) => setTotals[name]);
  if (findingSets.length > 0) {
    const totals = findingSets.map((name) => setTotals[name]).reduce(add);
    gate("finding precision", findingSets, summarize("finding", totals).precision, ">=", 0.8);
  }
  if (setTotals.brownfield) {
    const { precision, recall } = summarize("candidate", setTotals.brownfield);
    gate("candidate precision", ["brownfield"], precision, ">=", 0.7);
    gate("candidate recall", ["brownfield"], recall, ">=", 0.6);
  }
  if (setTotals["change-impact"]) {
    const { precision, recall } = summarize("impact", setTotals["change-impact"]);
    gate("impact recall", ["change-impact"], recall, ">=", 0.8);
    gate("impact precision", ["change-impact"], precision, ">=", 0.7);
  }
  if (setTotals["context-relevance"]) {
    const { relevance, falseInclusion } = summarize("context", setTotals["context-relevance"]);
    gate("context relevance", ["context-relevance"], relevance, ">=", 0.8);
    gate("false inclusion", ["context-relevance"], falseInclusion, "<=", 0.15);
  }
  return gates;
}

export async function scoreSets(sets, { run = runCase } = {}) {
  const results = {};
  for (const set of sets) {
    const cases = [];
    for (const entry of set.cases) {
      const actual = await run(set, entry);
      cases.push({ id: entry.id, actual: [...new Set(actual)].sort(), score: scoreCase(set.metric, entry.expected, actual) });
    }
    const totals = sumCases(set.metric, cases);
    results[set.problem] = { metric: set.metric, reviewStatus: set.reviewStatus, caseCount: cases.length, totals, ...summarize(set.metric, totals), cases };
  }
  const gates = gateResults(Object.fromEntries(Object.entries(results).map(([name, value]) => [name, value.totals])));
  return { sets: results, gates, pass: gates.every((entry) => entry.verdict === "PASS") };
}

// ---------- output ----------

const shown = (value) => (value === null || value === undefined ? "-" : value.toFixed(2));

export function formatTable({ sets, gates }) {
  const lines = [`${"set".padEnd(18)} ${"cases".padStart(5)} ${"precision".padStart(9)} ${"recall".padStart(6)}  ${"target".padEnd(44)} verdict`];
  for (const [name, set] of Object.entries(sets)) {
    const own = gates.filter((entry) => entry.sets.includes(name));
    const target = own.length > 0 ? own.map((entry) => `${entry.name} ${entry.target}`).join(", ") : "report only";
    const verdict = own.length === 0 ? "REPORT" : own.every((entry) => entry.verdict === "PASS") ? "PASS" : "FAIL";
    const precision = set.metric === "context" ? set.falseInclusion : set.precision;
    const recall = set.metric === "context" ? set.relevance : set.recall;
    const label = set.metric === "context" ? `${name} *` : name;
    lines.push(`${label.padEnd(18)} ${String(set.caseCount).padStart(5)} ${shown(precision).padStart(9)} ${shown(recall).padStart(6)}  ${target.padEnd(44)} ${verdict}`);
  }
  if (sets["context-relevance"]) lines.push("* context-relevance shows false inclusion as precision and relevance as recall");
  lines.push("");
  for (const entry of gates) lines.push(`${entry.name.padEnd(20)} ${shown(entry.value).padStart(5)}  ${entry.target.padEnd(7)}  ${entry.verdict}`);
  return `${lines.join("\n")}\n`;
}

// ---------- CLI ----------

export async function readSets(dir = LABELLED) {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  return Promise.all(names.map(async (name) => ({ file: name, set: JSON.parse(await readFile(join(dir, name), "utf8")) })));
}

export async function main(argv, { loadSets = readSets, run = runCase, out = (text) => process.stdout.write(text), resultsDir = RESULTS, now = () => new Date() } = {}) {
  const release = argv.includes("--release");
  const only = argv.includes("--set") ? argv[argv.indexOf("--set") + 1] : null;
  let entries = await loadSets();
  if (only) entries = entries.filter(({ set }) => set.problem === only);
  if (entries.length === 0) {
    out(only ? `No labelled set named ${only}\n` : "No labelled sets found\n");
    return 1;
  }
  let invalid = false;
  for (const { file, set } of entries) {
    for (const problem of checkSet(set)) {
      out(`${file}: ${problem}\n`);
      invalid = true;
    }
  }
  if (invalid) return 1;
  if (release) {
    const drafts = entries.filter(({ set }) => set.reviewStatus !== "reviewed");
    for (const { set } of drafts) out(`Labelled set ${set.problem} is not reviewed\n`);
    if (drafts.length > 0) return 1;
  }
  const startedAt = now().toISOString();
  const scored = await scoreSets(entries.map(({ set }) => set), { run });
  out(formatTable(scored));
  const drafts = entries.filter(({ set }) => set.reviewStatus !== "reviewed").map(({ set }) => set.problem);
  if (drafts.length > 0) out(`Draft sets (labels not yet reviewed by a person): ${drafts.join(", ")}\n`);
  if (resultsDir) {
    await mkdir(resultsDir, { recursive: true });
    const file = join(resultsDir, `quality-${startedAt.slice(0, 10)}.json`);
    const environment = { os: platform(), cpu: cpus()[0]?.model ?? "unknown", cores: cpus().length, memoryMb: Math.round(totalmem() / 2 ** 20), node: process.versions.node };
    await writeFile(file, stableStringify({ schemaVersion: 1, startedAt, release, environment, ...scored }));
    out(`${scored.pass ? "PASS" : "FAIL"}  ${file}\n`);
  }
  return scored.pass ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 2;
  });
}
