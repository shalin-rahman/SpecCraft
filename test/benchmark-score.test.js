import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSet, gateResults, main, MIN_CASES, readSets, runCase, scoreCase, scoreSets } from "../benchmarks/score.js";

const LIB = "benchmarks/fixtures/library-app";
const MEM = "test/fixtures/membership-app";

function makeSet(problem, metric, cases, extra = {}) {
  return {
    schemaVersion: 1, problem, metric, description: `${problem} test set`, fixture: null,
    reviewStatus: "draft", reviewedBy: null, reviewedAt: null, cases, ...extra
  };
}
// A valid set of the minimum size whose cases all expect `expected`.
const fullSet = (problem, metric, expected, extra) =>
  makeSet(problem, metric, Array.from({ length: MIN_CASES[problem] }, (_, index) => ({ id: `c${index}`, input: {}, expected })), extra);

test("finding precision sums over the three finding sets", () => {
  const gates = gateResults({
    ambiguity: { truePositive: 9, falsePositive: 1, falseNegative: 0 },
    incompleteness: { truePositive: 0, falsePositive: 0, falseNegative: 3 },
    contradiction: { truePositive: 0, falsePositive: 1, falseNegative: 5 }
  });
  const finding = gates.find((gate) => gate.name === "finding precision");
  // Pooled 9 / 11, not the mean of per-set precision (0.45).
  assert.equal(finding.value, 9 / 11);
  assert.equal(finding.verdict, "PASS");
  assert.deepEqual(finding.sets, ["ambiguity", "incompleteness", "contradiction"]);
});

test("impact recall and precision sum over cases and gate at 0.80 and 0.70", async () => {
  const set = makeSet("change-impact", "impact", [
    { id: "a", input: { id: "REQ-1" }, expected: ["x", "y"] },
    { id: "b", input: { id: "REQ-2" }, expected: ["z", "w"] }
  ]);
  const produced = { a: ["x", "y", "extra"], b: ["z"] };
  const scored = await scoreSets([set], { run: async (_, entry) => produced[entry.id] });
  assert.deepEqual(scored.sets["change-impact"].totals, { truePositive: 3, falsePositive: 1, falseNegative: 1 });
  const verdicts = Object.fromEntries(scored.gates.map((gate) => [gate.name, gate.verdict]));
  assert.deepEqual(verdicts, { "impact recall": "FAIL", "impact precision": "PASS" });

  const atTarget = gateResults({ "change-impact": { truePositive: 56, falsePositive: 24, falseNegative: 14 } });
  assert.deepEqual(atTarget.map((gate) => [gate.name, gate.value, gate.verdict]), [
    ["impact recall", 0.8, "PASS"], ["impact precision", 0.7, "PASS"]
  ]);
});

test("a case fixture overrides the set fixture", async () => {
  const set = makeSet("req-to-test", "link", [], { fixture: LIB });
  assert.deepEqual(await runCase(set, { id: "own", input: { id: "REQ-0001" }, expected: [] }), ["REQ-0001->code:test/loans.test.js"]);
  assert.deepEqual(await runCase(set, { id: "override", fixture: MEM, input: { id: "REQ-0001" }, expected: [] }), ["REQ-0001->code:test/membership.test.js"]);
});

test("context relevance is recall of mustInclude", () => {
  const score = scoreCase("context", { mustInclude: ["a", "b", "c", "d"], irrelevant: [] }, ["a", "c", "x"]);
  assert.equal(score.relevantIncluded, 2);
  assert.equal(score.mustInclude, 4);
  assert.deepEqual(score.missing, ["b", "d"]);
  const gate = gateResults({ "context-relevance": { included: 3, mustInclude: 4, relevantIncluded: 2, irrelevantIncluded: 0 } })
    .find((entry) => entry.name === "context relevance");
  assert.equal(gate.value, 0.5);
  assert.equal(gate.verdict, "FAIL");
});

test("false inclusion counts irrelevant over included", () => {
  const score = scoreCase("context", { mustInclude: ["a"], irrelevant: ["x", "y", "z"] }, ["a", "x", "y", "q"]);
  assert.equal(score.irrelevantIncluded, 2);
  assert.equal(score.included, 4);
  const gate = gateResults({ "context-relevance": score }).find((entry) => entry.name === "false inclusion");
  assert.equal(gate.value, 0.5);
  assert.equal(gate.verdict, "FAIL");
});

test("neutral items count only in the false inclusion denominator", () => {
  const expected = { mustInclude: ["a"], irrelevant: ["x"] };
  const without = scoreCase("context", expected, ["a", "x"]);
  const withNeutral = scoreCase("context", expected, ["a", "x", "n1", "n2"]);
  assert.equal(withNeutral.relevantIncluded, without.relevantIncluded);
  assert.equal(withNeutral.irrelevantIncluded, without.irrelevantIncluded);
  assert.equal(without.irrelevantIncluded / without.included, 0.5);
  assert.equal(withNeutral.irrelevantIncluded / withNeutral.included, 0.25);
});

test("release mode fails on a draft set", async () => {
  const output = [];
  const code = await main(["--release"], {
    loadSets: async () => [{ file: "ambiguity.json", set: fullSet("ambiguity", "finding", []) }],
    run: async () => { throw new Error("release check must run before scoring"); },
    out: (text) => output.push(text),
    resultsDir: null
  });
  assert.equal(code, 1);
  assert.match(output.join(""), /Labelled set ambiguity is not reviewed/);
});

test("score exits 1 when a gated target is missed", async () => {
  const set = fullSet("ambiguity", "finding", ["k"]);
  const run = (produced) => main([], { loadSets: async () => [{ file: "ambiguity.json", set }], run: async () => produced, out: () => {}, resultsDir: null });
  assert.equal(await run(["k", "wrong"]), 1); // precision 0.5
  assert.equal(await run(["k"]), 0);
  // A report-only set has no gate to miss.
  assert.equal(await main([], {
    loadSets: async () => [{ file: "req-to-test.json", set: fullSet("req-to-test", "link", ["k"]) }],
    run: async () => [], out: () => {}, resultsDir: null
  }), 0);
});

test("every labelled set matches the schema and minimum case count", async () => {
  const entries = await readSets();
  assert.deepEqual(entries.map(({ set }) => set.problem).sort(), Object.keys(MIN_CASES).sort());
  for (const { file, set } of entries) {
    assert.deepEqual(checkSet(set), [], file);
    assert.equal(`${set.problem}.json`, file);
  }
});

test("a set with an unknown metric fails the schema check", () => {
  const set = fullSet("ambiguity", "finding", []);
  assert.deepEqual(checkSet(set), []);
  assert.deepEqual(checkSet({ ...set, metric: "vibes" }), ["metric must be finding for ambiguity"]);
});

test("a set with reviewStatus reviewed and reviewedBy null fails the schema check", () => {
  const set = fullSet("ambiguity", "finding", []);
  assert.deepEqual(checkSet({ ...set, reviewStatus: "reviewed", reviewedAt: "2026-12-18" }), ["reviewedBy must name the person who reviewed the set"]);
  assert.deepEqual(checkSet({ ...set, reviewedBy: "someone" }), ["reviewedBy and reviewedAt must be null until a person reviews the set"]);
});
