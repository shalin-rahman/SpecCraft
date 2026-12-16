// Spec 013 T006-T007: pure mapping from code facts to candidate drafts and skips.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  guardText, humanize, normalizeRoutePath, planCandidates, scenarioFromComments, testLevel
} from "../src/reverse-engineer.js";

// ---------- T006 helpers ----------

test("normalize route path", () => {
  assert.equal(normalizeRoutePath("/members/:id/close"), "/members/{id}/close");
  assert.equal(normalizeRoutePath("/a/"), "/a");
  assert.equal(normalizeRoutePath("/"), "/");
  assert.equal(normalizeRoutePath("/a/:x/:y"), "/a/{x}/{y}");
});

test("humanize", () => {
  assert.equal(humanize("closeMembership"), "Close membership");
  assert.equal(humanize("get_user_by_id"), "Get user by id");
  assert.equal(humanize("run2Fast"), "Run2 fast");
  assert.equal(humanize("a".repeat(300)).length, 200);
});

test("test level", () => {
  assert.equal(testLevel("test/e2e/a.test.js"), "e2e");
  assert.equal(testLevel("test/a.e2e.test.js"), "e2e");
  assert.equal(testLevel("test/integration/a.test.js"), "integration");
  assert.equal(testLevel("test/a.int.test.js"), "integration");
  assert.equal(testLevel("test/a.test.js"), "unit");
});

test("scenario from comments", async () => {
  const text = await readFile(new URL("./fixtures/membership-app/test/membership.test.js", import.meta.url), "utf8");
  const lines = text.replace(/\r\n/g, "\n").split("\n").slice(4, 12);
  assert.deepEqual(scenarioFromComments(lines, "closes a membership with zero balance"), {
    id: "SC-1",
    given: "an active member with zero balance",
    when: "the member is closed",
    then: "the state is CLOSED"
  });
});

test("scenario fallback", () => {
  assert.deepEqual(scenarioFromComments(["test(\"t\", () => {", "  ok();", "});"], "t"), {
    id: "SC-1", given: "Not stated in the test", when: "t", then: "The test assertions pass"
  });
});

test("scenario partial", () => {
  assert.deepEqual(scenarioFromComments(["  // Then: ok"], "t"), {
    id: "SC-1", given: "Not stated in the test", when: "t", then: "ok"
  });
});

test("python comments", () => {
  const scenario = scenarioFromComments(["    # Given a", "    # When b", "    # Then c"], "t");
  assert.deepEqual([scenario.given, scenario.when, scenario.then], ["a", "b", "c"]);
});

// ---------- T007 planCandidates ----------

const route = (method, path, extra = {}) => ({
  id: `src/r.js#${method} ${path}`, method, path, file: "src/r.js", line: 1, endLine: 1, handler: null, isTest: false, ...extra
});
const fn = (name, extra = {}) => ({
  id: `src/a.js#${name}`, name, kind: "function", file: "src/a.js", line: 1, endLine: 3, exported: true, isTest: false,
  language: "javascript", ...extra
});
const spec = (name, extra = {}) => ({ id: `test/a.test.js#test:${name}`, name, file: "test/a.test.js", line: 1, endLine: 3, ...extra });
const facts = ({ routes = [], symbols = [], tests = [] } = {}) => ({ routes, symbols, tests });
const api = (id, method, path, extra = {}) => ({ id, type: "api", method, path, status: "approved", source: "human", evidence: [], ...extra });
const req = (id, extra = {}) => ({ id, type: "requirement", status: "proposed", source: "reverse-engineered", evidence: [], ...extra });
const link = (id, from, to, extra = {}) => ({ id, from, to, type: "implemented-in", status: "proposed", ...extra });
const readLines = () => ["test(\"x\", () => {", "  ok();", "});"];

test("route draft", () => {
  const { drafts, skipped } = planCandidates({ facts: facts({ routes: [route("POST", "/a/:id", { handler: "h" })] }) });
  assert.equal(drafts.length, 1);
  assert.deepEqual(skipped, []);
  const [draft] = drafts;
  assert.equal(draft.item.type, "api");
  assert.equal(draft.item.path, "/a/{id}");
  assert.equal(draft.item.title, "POST /a/{id}");
  assert.match(draft.item.statement, /handled by h in src\/r\.js/);
  assert.equal(draft.link.type, "defined-in");
  assert.equal(draft.link.to, "code:src/r.js");
  assert.equal(draft.evidence.symbol, "POST /a/:id");
  assert.equal(draft.item.confidence, 0.5);
});

test("function draft", () => {
  const [draft] = planCandidates({ facts: facts({ symbols: [fn("doThing")] }) }).drafts;
  assert.equal(draft.item.kind, "functional");
  assert.equal(draft.item.priority, "medium");
  assert.equal(draft.item.title, "Do thing");
  assert.equal(draft.link.to, "code:src/a.js#doThing");
  assert.equal(draft.link.type, "implemented-in");
  assert.equal(draft.item.confidence, 0.4);
});

test("python function confidence", () => {
  const [draft] = planCandidates({ facts: facts({ symbols: [fn("do_thing", { language: "python", file: "src/a.py" })] }) }).drafts;
  assert.equal(draft.item.confidence, 0.3);
});

test("class not a candidate", () => {
  const { drafts } = planCandidates({ facts: facts({ symbols: [fn("K", { kind: "class" }), fn("K.m", { kind: "method" })] }) });
  assert.deepEqual(drafts.map((draft) => draft.key), ["requirement|src/a.js#K.m"]);
  assert.equal(drafts[0].item.title, "M");
});

test("test file function skipped", () => {
  const plan = planCandidates({ facts: facts({ symbols: [fn("helper", { isTest: true })] }) });
  assert.deepEqual(plan, { drafts: [], skipped: [] });
});

test("test draft", () => {
  const [draft] = planCandidates({ facts: facts({ tests: [spec("x")] }), readLines }).drafts;
  assert.deepEqual(draft.item.codeRefs, ["code:test/a.test.js"]);
  assert.equal(draft.item.scenarios.length, 1);
  assert.equal(draft.link, null);
});

test("container describe", () => {
  const { drafts, skipped } = planCandidates({
    facts: facts({ tests: [spec("group", { line: 1, endLine: 10 }), spec("inner", { line: 2, endLine: 4 })] }), readLines
  });
  assert.deepEqual(drafts.map((draft) => draft.key), ["test-spec|test/a.test.js#inner"]);
  assert.deepEqual(skipped.map(({ key, reason }) => [key, reason]), [["test-spec|test/a.test.js#group", "container"]]);
});

test("long title", () => {
  const name = "t".repeat(250);
  const [draft] = planCandidates({ facts: facts({ tests: [spec(name)] }), readLines }).drafts;
  assert.equal(draft.item.title.length, 200);
  assert.equal(draft.key, `test-spec|test/a.test.js#${name}`);
});

test("duplicate-in-run", () => {
  const { drafts, skipped } = planCandidates({ facts: facts({ routes: [route("GET", "/x/:id"), route("GET", "/x/:id/")] }) });
  assert.equal(drafts.length, 1);
  assert.deepEqual(skipped.map(({ reason }) => reason), ["duplicate-in-run"]);
});

test("rejected-before beats covered", () => {
  const items = [
    api("API-0001", "GET", "/x/{id}", { status: "rejected", source: "reverse-engineered" }),
    api("API-0002", "GET", "/x/{id}")
  ];
  const { skipped } = planCandidates({ facts: facts({ routes: [route("GET", "/x/:id")] }), items });
  assert.deepEqual(skipped.map(({ reason, by }) => [reason, by]), [["rejected-before", ["API-0001"]]]);
});

test("exists", () => {
  const items = [req("REQ-0001"), link("LINK-0001", "REQ-0001", "code:src/a.js#doThing")];
  const { skipped } = planCandidates({ facts: facts({ symbols: [fn("doThing")] }), items });
  assert.deepEqual(skipped.map(({ reason, by }) => [reason, by]), [["exists", ["REQ-0001"]]]);
});

const evidenceFor = (name) => ({
  id: "EVD-0001", type: "evidence", status: "approved", source: "human", evidence: [], locator: { path: "src/a.js", startLine: 1, endLine: 3, symbol: name }
});

test("covered by link before evidence", () => {
  const items = [
    req("REQ-0001", { source: "human", status: "approved", evidence: ["EVD-0001"] }), evidenceFor("doThing"),
    link("LINK-0002", "REQ-0009", "code:src/a.js#doThing", { status: "approved" })
  ];
  const { skipped } = planCandidates({ facts: facts({ symbols: [fn("doThing")] }), items });
  assert.deepEqual(skipped.map(({ reason, by }) => [reason, by]), [["covered", ["LINK-0002"]]]);
});

test("covered by evidence", () => {
  const items = [req("REQ-0001", { source: "human", status: "approved", evidence: ["EVD-0001"] }), evidenceFor("doThing")];
  const { skipped } = planCandidates({ facts: facts({ symbols: [fn("doThing")] }), items });
  assert.deepEqual(skipped.map(({ reason, by }) => [reason, by]), [["covered", ["REQ-0001"]]]);
});

test("rejected link does not cover", () => {
  const items = [link("LINK-0001", "REQ-0001", "code:src/a.js#doThing", { status: "rejected" })];
  const { drafts, skipped } = planCandidates({ facts: facts({ symbols: [fn("doThing")] }), items });
  assert.equal(drafts.length, 1);
  assert.deepEqual(skipped, []);
});

test("method covered by class link", () => {
  const items = [link("LINK-0001", "REQ-0001", "code:src/a.js#K", { status: "approved" })];
  const { skipped } = planCandidates({ facts: facts({ symbols: [fn("K.m", { kind: "method" })] }), items });
  assert.deepEqual(skipped.map(({ reason, by }) => [reason, by]), [["covered", ["LINK-0001"]]]);
});

test("unsupported name", () => {
  const { drafts, skipped } = planCandidates({ facts: facts({ symbols: [fn("a b")] }) });
  assert.equal(drafts.length, 0);
  assert.deepEqual(skipped.map(({ reason }) => reason), ["unsupported-name"]);
});

test("kinds filter", () => {
  const all = facts({ routes: [route("GET", "/x")], symbols: [fn("doThing")], tests: [spec("x")] });
  const items = [api("API-0001", "GET", "/x"), link("LINK-0001", "REQ-0001", "code:src/a.js#doThing")];
  const { drafts, skipped } = planCandidates({ facts: all, kinds: ["test"], items, readLines });
  assert.deepEqual(drafts.map((draft) => draft.kind), ["test"]);
  assert.deepEqual(skipped, []);
});

test("deterministic", () => {
  const input = () => ({
    facts: facts({ routes: [route("GET", "/x"), route("GET", "/x/")], symbols: [fn("doThing"), fn("K.m", { kind: "method" })], tests: [spec("x")] }),
    items: [api("API-0001", "POST", "/y")],
    readLines
  });
  assert.deepEqual(planCandidates(input()), planCandidates(input()));
});

// ---------- T016 guard -> rule (data model §4.5, §5, §6) ----------

const KEY_LIKE = "AKIAABCDEFGHIJKLMNOP";
const guard = (condition, extra = {}) => ({
  id: "src/a.js#doThing@2", symbol: "doThing", file: "src/a.js", line: 2, endLine: 2, condition, errorName: "RangeError",
  message: "neg", exported: true, isTest: false, language: "javascript", ...extra
});
const rule = (id, condition, extra = {}) => ({
  id, type: "rule", condition, status: "approved", source: "human", evidence: [], ...extra
});
const guardPlan = (guards, items = []) => planCandidates({ facts: { ...facts(), guards }, items });
const outcome = ({ reason, by }) => [reason, by];
const REF = "code:src/a.js#doThing";

test("guard text", () => {
  assert.equal(guardText("a  &&\n   b"), "a && b");
  const masked = guardText(`key !== "${KEY_LIKE}"`);
  assert.ok(masked.includes("[REDACTED]"));
  assert.ok(!masked.includes("AKIA"));
});

test("rule draft", () => {
  const [draft] = guardPlan([guard("x < 0")]).drafts;
  const { item } = draft;
  assert.deepEqual(
    [item.type, item.ruleKind, item.title, item.condition, item.consequence, item.exceptions, item.confidence],
    ["rule", "validation", "neg", "x < 0", "doThing throws RangeError: neg", [], 0.3]
  );
  assert.equal(item.statement,
    "Candidate from code: doThing in src/a.js rejects the call when x < 0. State the business rule this guard enforces before approval.");
  assert.deepEqual([draft.link.to, draft.link.type], [REF, "implemented-in"]);
  assert.deepEqual(draft.evidence, { kind: "code", path: "src/a.js", startLine: 2, endLine: 2, symbol: "doThing" });
  assert.equal(draft.key, "rule|src/a.js#doThing if x < 0");
});

test("title and consequence fallbacks", () => {
  const item = (extra) => guardPlan([guard("x", extra)]).drafts[0].item;
  assert.deepEqual([item({ message: null }).title, item({ message: null }).consequence],
    ["Guard in Do thing", "doThing throws RangeError"]);
  assert.equal(item({ errorName: null, message: "m" }).consequence, "doThing throws an error: m");
  assert.equal(item({ errorName: null, message: null }).consequence, "doThing throws an error");
});

test("secret in condition", () => {
  const [draft] = guardPlan([guard(`token == "${KEY_LIKE}"`, { message: `bad ${KEY_LIKE}` })]).drafts;
  for (const text of [draft.item.condition, draft.item.statement, draft.key]) assert.ok(text.includes("[REDACTED]"), text);
  assert.ok(!JSON.stringify(draft).includes("AKIA"));
});

test("non-exported or test guard", () => {
  assert.deepEqual(guardPlan([guard("x", { exported: false }), guard("y", { isTest: true })]), { drafts: [], skipped: [] });
});

test("duplicate condition", () => {
  const { drafts, skipped } = guardPlan([guard("x < 0"), guard("x  <\n 0", { line: 3, endLine: 4 })]);
  assert.equal(drafts.length, 1);
  assert.deepEqual(skipped.map(({ reason }) => reason), ["duplicate-in-run"]);
});

test("exists rule", () => {
  const items = [
    rule("RULE-0001", "x < 0", { status: "proposed", source: "reverse-engineered" }),
    link("LINK-0001", "RULE-0001", REF)
  ];
  assert.deepEqual(guardPlan([guard("x < 0")], items).skipped.map(outcome), [["exists", ["RULE-0001"]]]);
});

test("covered by direct link", () => {
  for (const [from, to] of [["RULE-0001", REF], [REF, "RULE-0001"]]) {
    const items = [rule("RULE-0001", "anything"), link("LINK-0001", from, to, { status: "approved" })];
    assert.deepEqual(guardPlan([guard("x < 0")], items).skipped.map(outcome), [["covered", ["RULE-0001"]]]);
  }
});

test("covered through requirement", () => {
  const items = (type, status = "approved") => [
    req("REQ-0001", { source: "human", status: "approved" }), rule("RULE-0001", "anything"),
    link("LINK-0001", "REQ-0001", REF, { status: "approved" }),
    link("LINK-0002", "REQ-0001", "RULE-0001", { type, status })
  ];
  for (const type of ["governed-by", "constrained-by"]) {
    assert.deepEqual(guardPlan([guard("x < 0")], items(type)).skipped.map(outcome), [["covered", ["RULE-0001"]]], type);
  }
  assert.equal(guardPlan([guard("x < 0")], items("governed-by", "rejected")).drafts.length, 1);
});

test("other reverse rule does not cover", () => {
  const items = [rule("RULE-0001", "y", { source: "reverse-engineered" }), link("LINK-0001", "RULE-0001", REF)];
  assert.equal(guardPlan([guard("x < 0")], items).drafts.length, 1);
});

test("unsupported symbol", () => {
  const { drafts, skipped } = guardPlan([guard("x", { symbol: "a b" })]);
  assert.equal(drafts.length, 0);
  assert.deepEqual(skipped.map(({ reason }) => reason), ["unsupported-name"]);
});

test("guard order", () => {
  const all = { ...facts({ routes: [route("GET", "/x")], symbols: [fn("other")], tests: [spec("x")] }), guards: [guard("x")] };
  const { drafts } = planCandidates({ facts: all, readLines });
  assert.deepEqual(drafts.map((draft) => draft.kind), ["route", "function", "test", "guard"]);
});

test("kinds guard only", () => {
  const all = { ...facts({ routes: [route("GET", "/x")], symbols: [fn("doThing")], tests: [spec("x")] }), guards: [guard("x")] };
  const items = [api("API-0001", "GET", "/x")];
  const { drafts, skipped } = planCandidates({ facts: all, kinds: ["guard"], items, readLines });
  assert.deepEqual(drafts.map((draft) => draft.kind), ["guard"]);
  assert.deepEqual(skipped, []);
});

// ---------- T017 rejections end when the code changes (data model §6.1) ----------

const HASH = `sha256:${"a".repeat(64)}`;
const OTHER_HASH = `sha256:${"b".repeat(64)}`;
const codeEvidence = (id, path = "src/a.js", contentHash = HASH, extra = {}) => ({
  id, type: "evidence", kind: "code", status: "approved", source: "human", evidence: [],
  locator: { path, startLine: 1, endLine: 3 }, contentHash, ...extra
});
const rejectedReq = (id, evidence = ["EVD-0001"]) => req(id, { status: "rejected", evidence });
const doThing = fn("doThing", { contentHash: HASH });
const functionPlan = (items) => planCandidates({ facts: facts({ symbols: [doThing] }), items });
// Rejecting an item leaves its link as it was, so these links stay "proposed".
const rejectedSetup = (...evidence) => [rejectedReq("REQ-0001"), link("LINK-0001", "REQ-0001", REF), ...evidence];
const replaced = ({ drafts, skipped }) => [drafts.map((draft) => draft.rejectedBefore), skipped];

test("rejected unchanged blocks", () => {
  assert.deepEqual(functionPlan(rejectedSetup(codeEvidence("EVD-0001"))).skipped.map(outcome),
    [["rejected-before", ["REQ-0001"]]]);
});

test("rejected changed comes back", () => {
  assert.deepEqual(replaced(functionPlan(rejectedSetup(codeEvidence("EVD-0001", "src/a.js", OTHER_HASH)))),
    [[["REQ-0001"]], []]);
});

test("rejected moved file", () => {
  assert.deepEqual(replaced(functionPlan(rejectedSetup(codeEvidence("EVD-0001", "src/old.js")))), [[["REQ-0001"]], []]);
});

test("rejected without code evidence holds", () => {
  const note = { id: "EVD-0001", type: "evidence", kind: "human-note", status: "approved", evidence: [], locator: {} };
  for (const items of [[rejectedReq("REQ-0001", []), link("LINK-0001", "REQ-0001", REF)], rejectedSetup(note)]) {
    assert.deepEqual(functionPlan(items).skipped.map(outcome), [["rejected-before", ["REQ-0001"]]]);
  }
});

test("only blocking items in by", () => {
  const items = [
    rejectedReq("REQ-0001"), codeEvidence("EVD-0001"), link("LINK-0001", "REQ-0001", REF),
    rejectedReq("REQ-0002", ["EVD-0002"]), codeEvidence("EVD-0002", "src/a.js", OTHER_HASH), link("LINK-0002", "REQ-0002", REF)
  ];
  assert.deepEqual(functionPlan(items).skipped.map(outcome), [["rejected-before", ["REQ-0001"]]]);
});

test("exists after change", () => {
  const items = [
    ...rejectedSetup(codeEvidence("EVD-0001", "src/a.js", OTHER_HASH)),
    req("REQ-0002"), link("LINK-0002", "REQ-0002", REF)
  ];
  const plan = functionPlan(items);
  assert.equal(plan.drafts.length, 0);
  assert.deepEqual(plan.skipped.map(outcome), [["exists", ["REQ-0002"]]]);
});

test("reverse rule candidates do not cover a function", () => {
  const items = [
    rule("RULE-0001", "x", { status: "proposed", source: "reverse-engineered", evidence: ["EVD-0001"] }),
    link("LINK-0001", "RULE-0001", REF, { source: "reverse-engineered" }),
    codeEvidence("EVD-0001", "src/a.js", HASH, { locator: { path: "src/a.js", startLine: 2, endLine: 2, symbol: "doThing" } })
  ];
  const plan = functionPlan(items);
  assert.equal(plan.drafts.length, 1);
  assert.deepEqual(plan.skipped, []);
});

test("each kind", () => {
  const changed = codeEvidence("EVD-0001", "src/a.js", OTHER_HASH);
  const rejected = { status: "rejected", source: "reverse-engineered", evidence: ["EVD-0001"] };
  const cases = {
    route: [facts({ routes: [route("GET", "/x/:id", { contentHash: HASH })] }),
      [api("API-0001", "GET", "/x/{id}", rejected), { ...changed, locator: { path: "src/r.js" } }], "API-0001"],
    test: [facts({ tests: [spec("x", { contentHash: HASH })] }),
      [{ id: "TEST-0001", type: "test-spec", title: "x", codeRefs: ["code:test/a.test.js"], ...rejected },
        { ...changed, kind: "test", locator: { path: "test/a.test.js" } }], "TEST-0001"],
    guard: [{ ...facts(), guards: [guard("x < 0", { contentHash: HASH })] },
      [rule("RULE-0001", "x < 0", rejected), link("LINK-0001", "RULE-0001", REF), changed], "RULE-0001"]
  };
  for (const [name, [input, items, id]] of Object.entries(cases)) {
    assert.deepEqual(replaced(planCandidates({ facts: input, items, readLines })), [[[id]], []], name);
  }
});
