// Spec 012 T004-T007: doc parsing, detectors and scores (pure functions).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PAIR_LIMIT, contentWords, parseRequirementDoc, runDetectors, scoreTargets, stem
} from "../src/review-engine.js";

const fixtureText = (path) => readFileSync(new URL(`./fixtures/membership-app/${path}`, import.meta.url), "utf8");
const fixtureItem = (path) => JSON.parse(fixtureText(`.spec/items/${path}`));
const DOC = "docs/requirements.md";
const ref = (id) => `doc:${DOC}#${id}`;
const fixtureSections = () => parseRequirementDoc(fixtureText(DOC), DOC).sections;

const requirement = (id, extra = {}) => ({
  id, type: "requirement", status: "approved", title: "Account closure", statement: "The member closes the account.",
  actors: ["member"], evidence: [],
  acceptanceCriteria: [{ id: "AC-1", given: "a member", when: "the member closes", then: "the request is rejected when the balance is not zero" }],
  ...extra
});

const of = (drafts, detector) => drafts.filter((entry) => entry.detector === detector);
const run = (input, detectorIds) => runDetectors({ allItems: input.items ?? [], ...input, detectorIds });

describe("doc parsing", () => {
  test("parses fixture sections", () => {
    const sections = fixtureSections();
    assert.deepEqual(sections.map((section) => section.id), ["REQ-104", "REQ-121", "REQ-130", "REQ-140"]);
    assert.equal(sections[0].startLine, 3);
    assert.equal(sections[0].endLine, 4);
    assert.equal(sections[0].target, ref("REQ-104"));
  });

  test("skips headings in code fences", () => {
    const { sections } = parseRequirementDoc("## REQ-1 A\ntext\n```\n## REQ-9 X\n```\nmore", DOC);
    assert.deepEqual(sections.map((section) => section.id), ["REQ-1"]);
  });

  test("deeper heading stays in body", () => {
    const { sections } = parseRequirementDoc("## REQ-1 A\nThe member pays.\n### Acceptance criteria\n- Given x\n", DOC);
    assert.equal(sections.length, 1);
    assert.equal(sections[0].hasAcceptanceCriteria, true);
    assert.equal(sections[0].endLine, 4);
  });

  test("no sections gives diagnostic", () => {
    const { sections, diagnostics } = parseRequirementDoc("# Notes\ntext", DOC);
    assert.deepEqual(sections, []);
    assert.equal(diagnostics[0].code, "no-requirements-found");
    assert.equal(diagnostics[0].path, DOC);
  });

  test("duplicate section id", () => {
    const { sections, diagnostics } = parseRequirementDoc("## REQ-1 A\none\n## REQ-1 B\ntwo", DOC);
    assert.equal(sections.length, 1);
    assert.equal(sections[0].title, "A");
    assert.equal(diagnostics[0].code, "duplicate-section-id");
  });

  test("stem examples", () => {
    assert.equal(stem("closure"), "clos");
    assert.equal(stem("closed"), "clos");
    assert.equal(stem("members"), "member");
    assert.equal(stem("is"), "is");
  });

  test("contentWords drops stopwords and digits", () => {
    assert.deepEqual(contentWords("A closed member may create transactions for 30 days").sort(), ["clos", "creat", "member", "transaction"]);
  });
});

describe("text detectors", () => {
  test("AC-05 fixture drafts", () => {
    const { drafts } = runDetectors({ sections: fixtureSections(), items: [], allItems: [] });
    const vague = of(drafts, "review.vague-term");
    assert.deepEqual(vague.map((entry) => [entry.targets[0], entry.fingerprintKey]).sort(),
      [[ref("REQ-130"), "fast"], [ref("REQ-130"), "quickly"]]);
    assert.deepEqual(of(drafts, "review.missing-actor").map((entry) => entry.targets), [[ref("REQ-140")]]);
    assert.deepEqual(of(drafts, "review.missing-acceptance-criteria").map((entry) => entry.targets[0]),
      ["REQ-104", "REQ-121", "REQ-130", "REQ-140"].map(ref));
    const contradiction = of(drafts, "review.contradiction");
    assert.equal(contradiction.length, 1);
    assert.deepEqual(contradiction[0].targets, [ref("REQ-104"), ref("REQ-121")]);
    assert.equal(contradiction[0].fingerprintKey, "clos,member");
    assert.equal(contradiction[0].severity, "high");
    assert.equal(drafts.length, 8);
    for (const entry of drafts) {
      assert.ok(entry.category && entry.severity && entry.targets.length >= 1 && entry.suggestedFix.length > 0, entry.detector);
    }
  });

  test("authorized is not vague", () => {
    const { sections } = parseRequirementDoc("## REQ-1 Approval\nAn authorized officer approves.", DOC);
    assert.deepEqual(of(runDetectors({ sections }).drafts, "review.vague-term"), []);
  });

  test("cannot is not permissive", () => {
    const items = [
      requirement("REQ-0001", { statement: "A member cannot close an account" }),
      requirement("REQ-0002", { statement: "A member cannot reopen an account" })
    ];
    assert.deepEqual(of(run({ items }, ["review.contradiction"]).drafts, "review.contradiction"), []);
  });

  test("stored requirement with actors field skips missing-actor", () => {
    const items = [requirement("REQ-0001", { statement: "A statement is generated every month.", actors: ["ACT-0001"] })];
    assert.deepEqual(run({ items }, ["review.missing-actor"]).drafts, []);
    const without = [requirement("REQ-0001", {
      statement: "A statement is generated every month.", actors: [], title: "Monthly statement", acceptanceCriteria: []
    })];
    assert.equal(run({ items: without }, ["review.missing-actor"]).drafts.length, 1);
  });

  test("duplicate at 0.8", () => {
    const items = [
      requirement("REQ-0001", { statement: "member closes account after approval" }),
      requirement("REQ-0002", { statement: "member closes account after approval today" })
    ];
    const drafts = of(run({ items }, ["review.duplicate"]).drafts, "review.duplicate");
    assert.equal(drafts.length, 1);
    assert.deepEqual(drafts[0].targets, ["REQ-0001", "REQ-0002"]);
    const short = [requirement("REQ-0001", { statement: "member closes" }), requirement("REQ-0002", { statement: "member closes" })];
    assert.deepEqual(run({ items: short }, ["review.duplicate"]).drafts, []);
  });

  test("pair limit", () => {
    const unique = (n) => [0, 1, 2].map((k) => `zq${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n % 26))}${"abc"[k]}`).join(" ");
    const items = [];
    for (let n = 0; n < 40; n += 1) {
      items.push(requirement(`REQ-${String(n + 1).padStart(4, "0")}`, { statement: `Member cannot close account ${unique(n)}` }));
      items.push(requirement(`REQ-${String(n + 41).padStart(4, "0")}`, { statement: `Member may close account ${unique(n + 40)}` }));
    }
    const { drafts, diagnostics } = run({ items }, ["review.contradiction", "review.duplicate"]);
    assert.ok(drafts.length > 0 && drafts.length <= PAIR_LIMIT, String(drafts.length));
    assert.deepEqual(diagnostics.map((entry) => entry.code), ["pair-limit-reached"]);
  });
});

describe("stored-item detectors", () => {
  test("rule conflict", () => {
    const rule = (id, consequence) => ({ id, type: "rule", status: "approved", title: id, statement: id, condition: id === "RULE-0001" ? "Balance = 0" : "balance  = 0", consequence });
    const { drafts } = run({ items: [rule("RULE-0001", "closure allowed"), rule("RULE-0002", "closure refused")] }, ["review.rule-conflict"]);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].severity, "high");
  });

  test("ambiguous transition", () => {
    const workflow = (guard) => ({
      id: "WF-0002", type: "workflow", status: "approved", title: "w", statement: "w", initialState: "A",
      states: [{ id: "A" }, { id: "B", terminal: true }, { id: "C", terminal: true }],
      transitions: [{ from: "A", to: "B", trigger: "go" }, { from: "A", to: "C", trigger: "go", ...(guard ? { guard } : {}) }]
    });
    const drafts = run({ items: [workflow()] }, ["review.workflow-ambiguous-transition"]).drafts;
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].fingerprintKey, "A|go");
    assert.deepEqual(run({ items: [workflow("balance = 0")] }, ["review.workflow-ambiguous-transition"]).drafts, []);
  });

  test("unreachable and dead end", () => {
    const item = {
      id: "WF-0002", type: "workflow", status: "approved", title: "w", statement: "w", initialState: "A",
      states: [{ id: "A" }, { id: "B" }, { id: "C" }, { id: "D", terminal: true }],
      transitions: [{ from: "A", to: "D", trigger: "t" }, { from: "B", to: "D", trigger: "t" }]
    };
    const { drafts } = run({ items: [item] }, ["review.workflow-unreachable-state", "review.workflow-dead-end"]);
    assert.deepEqual(of(drafts, "review.workflow-unreachable-state").map((entry) => entry.fingerprintKey), ["B", "C"]);
    assert.deepEqual(of(drafts, "review.workflow-dead-end").map((entry) => entry.fingerprintKey), ["C"]);
  });

  test("fixture workflow is clean", () => {
    const { drafts } = run({ items: [fixtureItem("workflow/WF-0001.json")] });
    assert.deepEqual(drafts.filter((entry) => entry.detector.startsWith("review.workflow")), []);
  });

  test("missing error case", () => {
    const criterion = (then) => ({ id: "AC-1", given: "a member", when: "the member closes", then });
    const one = requirement("REQ-0001", { acceptanceCriteria: [criterion("closure recorded")] });
    const drafts = run({ items: [one] }, ["review.missing-error-case"]).drafts;
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].severity, "low");
    const two = requirement("REQ-0001", { acceptanceCriteria: [criterion("closure recorded"), { ...criterion("request rejected"), id: "AC-2" }] });
    assert.deepEqual(run({ items: [two] }, ["review.missing-error-case"]).drafts, []);
  });

  test("api checks", () => {
    const api = fixtureItem("api/API-0001.json");
    const ids = ["review.api-missing-error-response", "review.api-missing-authorization"];
    assert.deepEqual(run({ items: [api] }, ids).drafts, []);
    const noError = { ...api, responses: api.responses.filter((response) => response.status < 400) };
    assert.deepEqual(run({ items: [noError] }, ids).drafts.map((entry) => entry.detector), ["review.api-missing-error-response"]);
    assert.deepEqual(run({ items: [{ ...api, authorization: "" }] }, ids).drafts.map((entry) => entry.detector), ["review.api-missing-authorization"]);
  });

  test("entity and actor checks", () => {
    const items = [
      { id: "ENT-0001", type: "entity", status: "approved", title: "Member", statement: "A member.", identifiers: [] },
      { id: "ACT-0001", type: "actor", status: "approved", title: "Officer", statement: "An officer.", actorKind: "role", permissions: [] }
    ];
    const { drafts } = run({ items }, ["review.entity-missing-identifier", "review.actor-missing-permissions"]);
    assert.deepEqual(drafts.map((entry) => [entry.detector, entry.targets[0]]),
      [["review.actor-missing-permissions", "ACT-0001"], ["review.entity-missing-identifier", "ENT-0001"]]);
  });

  test("stale reference", () => {
    const missing = requirement("REQ-0001", { evidence: ["EVD-9999"] });
    const medium = run({ items: [missing] }, ["review.stale-reference"]).drafts;
    assert.deepEqual(medium.map((entry) => [entry.severity, entry.fingerprintKey]), [["medium", "EVD-9999"]]);
    const old = requirement("REQ-0002", { status: "deprecated" });
    const links = [{ id: "LINK-0001", from: "REQ-0001", to: "REQ-0002", type: "depends-on", status: "approved" }];
    const low = runDetectors({ items: [requirement("REQ-0001")], allItems: [requirement("REQ-0001"), old], links, detectorIds: ["review.stale-reference"] }).drafts;
    assert.deepEqual(low.map((entry) => [entry.severity, entry.fingerprintKey]), [["low", "REQ-0002"]]);
  });

  test("rejected items are skipped", () => {
    const items = [requirement("REQ-0001", { status: "rejected", acceptanceCriteria: [] })];
    assert.deepEqual(run({ items }).drafts, []);
  });
});

describe("scores", () => {
  const finding = (category, severity, target = "REQ-0001") => ({ category, severity, targets: [target] });

  test("scores from weights", () => {
    const [score] = scoreTargets({ targets: ["REQ-0001"], drafts: [finding("ambiguity", "medium"), finding("contradiction", "high")] });
    assert.equal(score.clarity, 0.75);
    assert.equal(score.completeness, 1);
    assert.equal(score.consistency, 0.5);
  });

  test("floor at zero", () => {
    const drafts = Array.from({ length: 5 }, () => finding("incompleteness", "high"));
    assert.equal(scoreTargets({ targets: ["REQ-0001"], drafts })[0].completeness, 0);
  });

  test("traceability", () => {
    const allItems = [requirement("REQ-0001", { evidence: ["EVD-0001"] })];
    assert.equal(scoreTargets({ targets: ["REQ-0001"], allItems, links: [] })[0].traceability, 0.5);
    assert.equal(scoreTargets({ targets: [ref("REQ-130")] })[0].traceability, null);
  });
});
