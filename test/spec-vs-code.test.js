// Spec 014 T005-T009: terms, clauses, H2, classification, undocumented code and the report.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BabelEvidenceProvider } from "../src/evidence-provider.js";
import { createSpecStore } from "../src/spec-store.js";
import { stableStringify } from "../src/stable-json.js";
import {
  compareSpecToCode, extractTerms, findInvertedGuards, matchClause, requirementClauses, splitClauses
} from "../src/spec-vs-code.js";
import { FIXED_CLOCK, FIXTURE_ROOT, copyFixture } from "./helpers/spec-fixture.js";

const expected = JSON.parse(await readFile(join(FIXTURE_ROOT, "expected.json"), "utf8"));

async function compareDir(dir, { scanPatch = {} } = {}) {
  const store = createSpecStore({ root: dir, clock: FIXED_CLOCK });
  const facts = await new BabelEvidenceProvider({ root: dir }).scan();
  return compareSpecToCode({
    items: await store.listItems(), links: await store.listLinks(), scan: { ...facts.scan, ...scanPatch },
    codeGraph: facts.codeGraph, symbols: facts.symbols, routes: facts.routes, storeRevision: await store.revision()
  });
}

async function withFixture(fn) {
  const { dir, cleanup } = await copyFixture();
  try {
    return await fn(dir);
  } finally {
    await cleanup();
  }
}

// Writes `files` to a temp repository and compares in-memory items and links against it.
async function compareInline({ files, items = [], links = [] }) {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-svc-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    const facts = await new BabelEvidenceProvider({ root: dir }).scan();
    return await compareSpecToCode({ items, links, scan: facts.scan, codeGraph: facts.codeGraph, symbols: facts.symbols, routes: facts.routes });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const requirement = (id, extra = {}) => ({
  id, type: "requirement", status: "approved", title: `${id} title`, statement: "s", confidence: 1, version: 2, evidence: [],
  acceptanceCriteria: [], ...extra
});
const link = (id, from, type, to, status = "approved", evidence = []) => ({ id, from, type, to, status, confidence: 1, evidence });
const resultOf = (report, id) => report.requirements.find((entry) => entry.id === id);

// ---------- T005 terms and clauses ----------

test("splits camelCase and drops stopwords", () => {
  assert.deepEqual(extractTerms("closeMembership must be the_balanceCheck"), ["balanc", "check", "clos", "membership"]);
});

test("strips one suffix only when 4 chars remain", () => {
  assert.deepEqual(extractTerms("closing"), ["clos"]);
  assert.deepEqual(extractTerms("uses"), ["uses"]);
  assert.deepEqual(extractTerms("approval recorded"), ["approv", "record"]);
});

test("maps zero to 0", () => {
  assert.deepEqual(extractTerms("zero one none"), ["0", "1"]);
});

test("splits clauses on and, semicolon and comma-and", () => {
  assert.deepEqual(splitClauses("a and b; c, and d"), ["a", "b", "c", "d"]);
  assert.deepEqual(splitClauses("  "), []);
});

test("uses rule condition over statement", () => {
  const rule = { id: "RULE-0001", condition: "balance = 0 and officer approval recorded", statement: "Closure is allowed only when" };
  const clauses = requirementClauses({ acceptanceCriteria: [] }, new Map([["RULE-0001", rule]]));
  assert.deepEqual(clauses, [
    { text: "balance = 0", source: "RULE-0001", terms: ["0", "balanc"] },
    { text: "officer approval recorded", source: "RULE-0001", terms: ["approv", "officer", "record"] }
  ]);
});

test("acceptance criteria give given and then clauses, not when, and repeats are kept once", () => {
  const clauses = requirementClauses({ acceptanceCriteria: [
    { id: "AC-1", given: "a member with zero balance", when: "the member closes", then: "the state is closed" },
    { id: "AC-2", given: "a member with zero balance", when: "x", then: "the closure is refused" }
  ] });
  assert.deepEqual(clauses.map((clause) => `${clause.source}:${clause.text}`),
    ["AC-1:a member with zero balance", "AC-1:the state is closed", "AC-2:the closure is refused"]);
});

test("matches clause at 0.6 threshold", () => {
  const clause = { terms: ["a", "b", "c"] };
  assert.deepEqual(matchClause(clause, new Set(["a", "b"])), { matched: true, ratio: 0.67 });
  assert.deepEqual(matchClause(clause, ["a"]), { matched: false, ratio: 0.33 });
});

test("single-term clause needs that term", () => {
  assert.equal(matchClause({ terms: ["officer"] }, ["officer"]).matched, true);
  assert.equal(matchClause({ terms: ["officer"] }, ["other"]).matched, false);
});

// ---------- T006 H2 ----------

const balanceRule = [{ text: "balance = 0", source: "RULE-0001" }];

test("flags === guard that throws", () => {
  const source = "function close(m) {\n  if (m.balance === 0) throw new Error(\"no\");\n}";
  assert.deepEqual(findInvertedGuards(balanceRule, source, { startLine: 10 }), [
    { line: 11, excerpt: "if (m.balance === 0) throw new Error(\"no\");", term: "balanc", value: "0" }
  ]);
});

test("flags guard that returns false within 3 lines", () => {
  const source = "if (member.balance == 0) {\n  log();\n  return false;\n}";
  assert.equal(findInvertedGuards([{ text: "balance is zero", source: "RULE-1" }], source).length, 1);
});

test("ignores !== and > guards", () => {
  const source = "if (m.balance !== 0) throw new Error(\"a\");\nif (m.balance > 0) throw new Error(\"b\");\nif (m.balance != 0) return false;";
  assert.deepEqual(findInvertedGuards(balanceRule, source), []);
});

test("ignores guard whose block does not reject", () => {
  const near = "if (m.balance === 0) {\n  return { ok: true };\n}";
  const far = "if (m.balance === 0) {\n  a();\n  b();\n  c();\n  throw new Error(\"late\");\n}";
  assert.deepEqual(findInvertedGuards(balanceRule, near), []);
  assert.deepEqual(findInvertedGuards(balanceRule, far), []);
});

test("string values must match too", () => {
  const rule = [{ text: "state equals \"ACTIVE\"", source: "RULE-1" }];
  assert.equal(findInvertedGuards(rule, "if (m.state === \"ACTIVE\") throw new Error(\"x\");").length, 1);
  assert.equal(findInvertedGuards(rule, "if (m.state === \"CLOSED\") throw new Error(\"x\");").length, 0);
});

// ---------- T007 classification ----------

test("fixture REQ-0001 is partial with unmatched officer clause", () => withFixture(async (dir) => {
  const result = resultOf(await compareDir(dir), "REQ-0001");
  assert.equal(result.class, "partial");
  assert.equal(result.severity, "medium");
  assert.deepEqual(result.reasons, ["unmatched-clause"]);
  assert.deepEqual(result.implementation, [{ link: "LINK-0004", code: "code:src/membership.js#closeMembership" }]);
  assert.deepEqual(result.tests, [{ link: "LINK-0007", code: "code:test/membership.test.js" }]);
  assert.deepEqual(result.contradictions.map((entry) => [entry.heuristic, entry.with, entry.link]), [["H1", "REQ-0004", "LINK-0005"]]);
  const officer = result.clauses.find((clause) => clause.text === "officer approval recorded");
  assert.deepEqual([officer.source, officer.matched, officer.ratio], ["RULE-0001", false, 0]);
  const balance = result.clauses.find((clause) => clause.text === "balance = 0");
  assert.deepEqual([balance.matched, balance.ratio], [true, 1]);
}));

test("fixture REQ-0002 is missing with no candidates", () => withFixture(async (dir) => {
  const result = resultOf(await compareDir(dir), "REQ-0002");
  assert.deepEqual([result.class, result.severity, result.candidates], ["missing", "high", []]);
}));

test("fixture REQ-0003 is contradiction via H1 code link LINK-0006", () => withFixture(async (dir) => {
  const result = resultOf(await compareDir(dir), "REQ-0003");
  assert.equal(result.class, "contradiction");
  assert.deepEqual(result.contradictions, [{
    heuristic: "H1", with: "code:src/transactions.js#createTransaction", link: "LINK-0006", confidence: 0.7,
    reason: "REQ-0003 contradicts code:src/transactions.js#createTransaction (proposed link)"
  }]);
  assert.equal(result.confidence, 0.7);
}));

test("fixture REQ-0004 is contradiction via H1 and REQ-0001 lists it", () => withFixture(async (dir) => {
  const report = await compareDir(dir);
  const result = resultOf(report, "REQ-0004");
  assert.equal(result.class, "contradiction");
  assert.deepEqual(result.contradictions.map((entry) => [entry.with, entry.link]), [["REQ-0001", "LINK-0005"]]);
  assert.equal(report.verificationState["REQ-0001"], "conflicted");
  for (const [id, klass] of Object.entries(expected.sync)) if (id.startsWith("REQ-")) assert.equal(resultOf(report, id).class, klass, id);
  assert.deepEqual(report.summary, { covered: 0, partial: 1, missing: 1, contradiction: 2, stale: 0, unverifiable: 0, undocumented: 4 });
  assert.deepEqual(report.verificationState, { "REQ-0001": "conflicted", "REQ-0002": "unverified", "REQ-0003": "conflicted", "REQ-0004": "conflicted" });
}));

const closeSource = "export function closeMembership(member) {\n  if (member.balance !== 0) throw new Error(\"Balance must be zero\");\n" +
  "  if (!member.officerApproval) throw new Error(\"Officer approval required\");\n  return { ...member, state: \"CLOSED\" };\n}\n";
const testSource = "import { closeMembership } from \"../src/m.js\";\ntest(\"closes\", () => closeMembership({}));\n";
const closeRequirement = requirement("REQ-0001", { acceptanceCriteria: [
  { id: "AC-1", given: "a member with zero balance and an officer approval", when: "closing", then: "the state is closed" }
] });

test("requirement with all clauses matched and a test link is covered", async () => {
  const report = await compareInline({
    files: { "src/m.js": closeSource, "test/m.test.js": testSource },
    items: [closeRequirement],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/m.js#closeMembership"), link("LINK-0002", "REQ-0001", "verified-by", "code:test/m.test.js")]
  });
  const result = resultOf(report, "REQ-0001");
  assert.deepEqual([result.class, result.severity, result.reasons], ["covered", "none", []]);
  assert.equal(report.verificationState["REQ-0001"], "verified");
});

test("matched clauses without a test link is partial with no-test", async () => {
  const report = await compareInline({
    files: { "src/m.js": closeSource },
    items: [closeRequirement],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/m.js#closeMembership")]
  });
  assert.deepEqual(resultOf(report, "REQ-0001").reasons, ["no-test"]);
  assert.equal(resultOf(report, "REQ-0001").class, "partial");
});

test("a test link to a non-test file does not count", async () => {
  const report = await compareInline({
    files: { "src/m.js": closeSource },
    items: [closeRequirement],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/m.js#closeMembership"), link("LINK-0002", "REQ-0001", "verified-by", "code:src/m.js")]
  });
  assert.deepEqual(resultOf(report, "REQ-0001").tests, []);
});

test("proposed implementation link does not cover", async () => {
  const report = await compareInline({
    files: { "src/m.js": closeSource },
    items: [closeRequirement],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/m.js#closeMembership", "proposed")]
  });
  const result = resultOf(report, "REQ-0001");
  assert.equal(result.class, "missing");
  assert.deepEqual(result.candidates, [{ link: "LINK-0001", code: "code:src/m.js#closeMembership" }]);
});

test("exported symbols that share the title terms are candidates", async () => {
  const report = await compareInline({
    files: { "src/m.js": closeSource },
    items: [requirement("REQ-0001", { title: "Close membership" })]
  });
  assert.deepEqual(resultOf(report, "REQ-0001").candidates, [{ code: "code:src/m.js#closeMembership", score: 1 }]);
  assert.equal(resultOf(report, "REQ-0001").class, "missing");
});

test("no clauses and no candidates is unverifiable", async () => {
  const report = await compareInline({ files: { "src/m.js": closeSource }, items: [requirement("REQ-0001", { title: "Quarterly report" })] });
  assert.deepEqual([resultOf(report, "REQ-0001").class, resultOf(report, "REQ-0001").severity], ["unverifiable", "low"]);
});

test("H2 inverted guard makes a contradiction", async () => {
  const inverted = "export function closeMembership(member) {\n  if (member.balance === 0) throw new Error(\"no\");\n  return member;\n}\n";
  const rule = { id: "RULE-0001", type: "rule", status: "approved", title: "r", statement: "s", condition: "balance = 0" };
  const report = await compareInline({
    files: { "src/m.js": inverted },
    items: [closeRequirement, rule],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/m.js#closeMembership"), link("LINK-0002", "REQ-0001", "governed-by", "RULE-0001")]
  });
  const result = resultOf(report, "REQ-0001");
  assert.equal(result.class, "contradiction");
  assert.deepEqual([result.contradictions[0].heuristic, result.contradictions[0].line, result.contradictions[0].confidence], ["H2", 2, 0.6]);
});

test("changed function body makes REQ-0001 stale with EVD-0003 hashes", () => withFixture(async (dir) => {
  const file = join(dir, "src", "membership.js");
  const evd = JSON.parse(await readFile(join(dir, ".spec", "items", "evidence", "EVD-0003.json"), "utf8"));
  await writeFile(file, (await readFile(file, "utf8")).replace("Outstanding balance must be zero", "Balance must be zero"));
  const result = resultOf(await compareDir(dir), "REQ-0001");
  assert.equal(result.class, "stale");
  assert.deepEqual(result.reasons, ["evidence-changed"]);
  assert.equal(result.stale.length, 1);
  assert.equal(result.stale[0].evidence, "EVD-0003");
  assert.equal(result.stale[0].expected, evd.contentHash);
  assert.match(result.stale[0].actual, /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(result.stale[0].actual, evd.contentHash);
}));

test("deleted file makes requirement stale with endpoint-missing", () => withFixture(async (dir) => {
  await unlink(join(dir, "src", "membership.js"));
  const report = await compareDir(dir);
  const result = resultOf(report, "REQ-0001");
  assert.equal(result.class, "stale");
  assert.deepEqual(result.stale, [
    { evidence: "EVD-0003", path: "src/membership.js", expected: result.stale[0].expected, actual: null },
    { link: "LINK-0004", code: "code:src/membership.js#closeMembership", reason: "endpoint-missing" }
  ]);
  assert.deepEqual(report.diagnostics, [{ code: "missing-code-endpoint", id: "code:src/membership.js#closeMembership", link: "LINK-0004" }]);
}));

// ---------- T008 undocumented ----------

test("fixture reports the four expected entries", () => withFixture(async (dir) => {
  const report = await compareDir(dir);
  assert.deepEqual(report.undocumented.map((entry) => entry.code), expected.sync.undocumented);
  assert.deepEqual(report.undocumented[2], {
    code: "code:src/routes.js#POST /members/:id/reopen", kind: "api", name: "POST /members/:id/reopen", path: "src/routes.js",
    line: 6, severity: "low", uncertain: false
  });
}));

const boxSource = "export class Box {\n  open() {\n    return 1;\n  }\n}\nexport function helper() {\n  return 2;\n}\nfunction hidden() {\n  return 3;\n}\n";

test("method of linked class is documented", async () => {
  const report = await compareInline({
    files: { "src/box.js": boxSource },
    items: [requirement("REQ-0001")],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/box.js#Box", "proposed")]
  });
  assert.deepEqual(report.undocumented.map((entry) => entry.code), ["code:src/box.js#helper"]);
});

test("file-level link documents its symbols", async () => {
  const report = await compareInline({
    files: { "src/box.js": boxSource },
    items: [requirement("REQ-0001")],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/box.js")]
  });
  assert.deepEqual(report.undocumented, []);
});

test("evidence locator overlap documents symbol", async () => {
  const evidence = { id: "EVD-0001", type: "evidence", status: "approved", kind: "code", locator: { path: "src/box.js", startLine: 7, endLine: 7 } };
  const report = await compareInline({ files: { "src/box.js": boxSource }, items: [evidence] });
  assert.deepEqual(report.undocumented.map((entry) => entry.code), ["code:src/box.js#Box", "code:src/box.js#Box.open"]);
});

test("test files never reported", async () => {
  const report = await compareInline({ files: { "test/box.test.js": boxSource } });
  assert.deepEqual(report.undocumented, []);
});

test("non-exported helper not reported", async () => {
  const report = await compareInline({ files: { "src/box.js": boxSource } });
  assert.ok(!report.undocumented.some((entry) => entry.code.endsWith("#hidden")));
  assert.ok(report.undocumented.some((entry) => entry.code.endsWith("#helper")));
});

// ---------- T009 report ----------

test("two runs are byte-identical apart from generatedAt", () => withFixture(async (dir) => {
  const first = stableStringify(await compareDir(dir));
  const second = stableStringify(await compareDir(dir));
  assert.equal(first, second);
  const report = JSON.parse(first);
  assert.equal(report.schemaVersion, 1);
  assert.match(report.storeRevision, /^sha256:/);
  assert.match(report.codeRevision, /^sha256:/);
  assert.deepEqual(report.scan, { files: 4, truncated: false });
}));

test("truncated scan marks missing as uncertain and lowers severity", () => withFixture(async (dir) => {
  const report = await compareDir(dir, { scanPatch: { truncated: true } });
  assert.equal(report.scan.truncated, true);
  const missing = resultOf(report, "REQ-0002");
  assert.deepEqual([missing.class, missing.uncertain, missing.severity], ["missing", true, "medium"]);
  assert.equal(resultOf(report, "REQ-0001").uncertain, false);
  for (const entry of report.undocumented) assert.deepEqual([entry.uncertain, entry.severity], [true, "none"]);
}));

test("secret in excerpt is redacted", async () => {
  const secret = "token = \"s3cr3t-value-123\"";
  const source = `export function closeMembership(member) {\n  if (member.balance === 0) { const ${secret}; throw new Error("x"); }\n}\n`;
  const rule = { id: "RULE-0001", type: "rule", status: "approved", title: "r", statement: "s", condition: `balance = 0; ${secret}` };
  const report = await compareInline({
    files: { "src/m.js": source },
    items: [requirement("REQ-0001"), rule],
    links: [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/m.js#closeMembership"), link("LINK-0002", "REQ-0001", "governed-by", "RULE-0001")]
  });
  const text = JSON.stringify(report);
  assert.ok(!text.includes("s3cr3t-value-123"), text);
  assert.match(resultOf(report, "REQ-0001").contradictions[0].excerpt, /\[REDACTED\]/);
});
