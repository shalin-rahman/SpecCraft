// Spec 013 T006-T007: pure mapping from code facts to candidate drafts and skips.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  humanize, normalizeRoutePath, planCandidates, scenarioFromComments, testLevel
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
