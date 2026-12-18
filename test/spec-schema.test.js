import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compareIds, formatId, parseId, typeForId, validateAgents, validateChangeset, validateItem, validateLink, validateProject
} from "../src/spec-schema.js";

const fixture = (path) => JSON.parse(readFileSync(new URL(`./fixtures/membership-app/.spec/${path}`, import.meta.url), "utf8"));
const REQ = () => fixture("items/requirement/REQ-0001.json");
const T = "2026-11-27T10:00:00.000Z";
const owner = { id: "fixture-owner", kind: "human" };

function failures(fn) {
  try {
    fn();
  } catch (error) {
    assert.equal(error.code, "VALIDATION_FAILED");
    return error.details.fields;
  }
  assert.fail("expected VALIDATION_FAILED");
}

const hasFailure = (fields, path, rule) =>
  assert.ok(fields.some((f) => f.path === path && f.rule === rule), `expected ${rule} at ${path}, got ${JSON.stringify(fields)}`);
const hasRule = (fields, rule) =>
  assert.ok(fields.some((f) => f.rule === rule), `expected rule ${rule}, got ${JSON.stringify(fields)}`);

test("formatId pads to four digits", () => {
  assert.equal(formatId("REQ", 7), "REQ-0007");
  assert.equal(formatId("REQ", 12345), "REQ-12345");
});

test("parseId rejects bad ids", () => {
  for (const id of ["REQ-7", "REQ-00007", "REQ-0000", "XYZ-0001"]) assert.equal(parseId(id), null, id);
  assert.deepEqual(parseId("REQ-0007"), { prefix: "REQ", n: 7, type: "requirement" });
  assert.deepEqual(parseId("REQ-10000"), { prefix: "REQ", n: 10000, type: "requirement" });
  assert.equal(typeForId("LINK-0001"), "link");
  assert.equal(typeForId("nope"), null);
});

test("compareIds is numeric", () => {
  assert.deepEqual(["REQ-10000", "REQ-9999"].sort(compareIds), ["REQ-9999", "REQ-10000"]);
});

test("valid requirement passes", () => {
  const item = REQ();
  assert.equal(validateItem(item), item);
});

test("every fixture item and link passes", () => {
  for (const path of ["items/rule/RULE-0001.json", "items/workflow/WF-0001.json", "items/api/API-0001.json",
    "items/evidence/EVD-0001.json", "items/evidence/EVD-0003.json"]) validateItem(fixture(path));
  validateLink(fixture("links/LINK-0004.json"));
  validateProject(fixture("project.json"));
});

test("collects every failure", () => {
  const item = REQ();
  delete item.title;
  item.status = "done";
  item.confidence = 2;
  const fields = failures(() => validateItem(item));
  hasFailure(fields, "title", "required");
  hasFailure(fields, "status", "enum");
  hasFailure(fields, "confidence", "max");
});

test("unknown field rejected", () => {
  const fields = failures(() => validateItem({ ...REQ(), relatedRequirements: [] }));
  hasFailure(fields, "relatedRequirements", "unknown");
});

test("non-human confidence capped", () => {
  const fields = failures(() => validateItem({ ...REQ(), source: "reverse-engineered", status: "proposed", confidence: 0.9 }));
  hasFailure(fields, "confidence", "max");
});

test("prefix must match type", () => {
  const fields = failures(() => validateItem({ ...REQ(), id: "RULE-0001", type: "requirement" }));
  hasFailure(fields, "id", "consistency");
});

test("workflow references", () => {
  const workflow = fixture("items/workflow/WF-0001.json");
  workflow.transitions[0].to = "NOWHERE";
  hasFailure(failures(() => validateItem(workflow)), "transitions[0].to", "reference");

  const noTerminal = fixture("items/workflow/WF-0001.json");
  noTerminal.states = noTerminal.states.map((state) => ({ ...state, terminal: false }));
  hasFailure(failures(() => validateItem(noTerminal)), "states", "consistency");
});

test("evidence path rules", () => {
  const outside = fixture("items/evidence/EVD-0001.json");
  outside.locator.path = "../etc/passwd";
  hasFailure(failures(() => validateItem(outside)), "locator.path", "pattern");

  const backwards = fixture("items/evidence/EVD-0001.json");
  backwards.locator.endLine = 1;
  hasFailure(failures(() => validateItem(backwards)), "locator.endLine", "consistency");
});

function clarification(extra) {
  return {
    id: "CLAR-0001", type: "clarification", title: "Officer role", statement: "Which officers can approve?",
    status: "proposed", source: "human", confidence: 1, version: 1,
    createdAt: T, updatedAt: T, createdBy: owner, updatedBy: owner,
    target: "REQ-0001", question: "Which officers can approve?", state: "open", answer: null, answeredBy: null, answeredAt: null,
    ...extra
  };
}

test("clarification answered needs answer", () => {
  assert.ok(validateItem(clarification({})));
  const fields = failures(() => validateItem(clarification({ state: "answered", answer: null, answeredBy: owner, answeredAt: T })));
  hasFailure(fields, "answer", "consistency");
});

test("finding resolved needs resolution", () => {
  const finding = {
    id: "FIND-0001", type: "finding", title: "Vague term", statement: "REQ-130 uses 'quickly'.",
    status: "proposed", source: "inferred", confidence: 0.7, version: 1,
    createdAt: T, updatedAt: T, createdBy: { id: "speccraft", kind: "system" }, updatedBy: { id: "speccraft", kind: "system" },
    category: "vague-term", severity: "medium", targets: ["doc:docs/requirements.md#REQ-130"], detector: "review.vague-term",
    state: "open", resolution: null, resolutionRationale: null, fingerprint: `sha256:${"a".repeat(64)}`
  };
  assert.ok(validateItem(finding));
  const fields = failures(() => validateItem({ ...finding, state: "resolved", resolution: null, resolutionRationale: "done" }));
  hasFailure(fields, "resolution", "consistency");
});

test("link endpoints", () => {
  const link = fixture("links/LINK-0001.json");
  hasRule(failures(() => validateLink({ ...link, from: "code:a.js", to: "code:b.js" })), "consistency");
  hasFailure(failures(() => validateLink({ ...link, type: "likes" })), "type", "enum");
});

test("changeset operations", () => {
  const changeset = {
    id: "CS-0001", title: "Tighten closure", rationale: "Officer approval was missing", status: "open",
    operations: [{ op: "update", target: "REQ-0001", patch: { priority: "critical" } }],
    version: 1, createdAt: T, updatedAt: T, createdBy: owner, updatedBy: owner
  };
  hasFailure(failures(() => validateChangeset(changeset)), "operations[0].baseVersion", "required");
  changeset.operations[0].baseVersion = 2;
  assert.ok(validateChangeset(changeset));
});

test("agents.json rejects approve", () => {
  const agent = { id: "agent:x", kind: "agent", createdAt: T, permissions: ["approve"] };
  hasRule(failures(() => validateAgents({ actors: [agent] })), "enum");
  hasRule(failures(() => validateAgents({ actors: [{ id: "agent:x", kind: "human", createdAt: T }] })), "consistency");
  hasRule(failures(() => validateAgents({ actors: [{ id: "agent:x", kind: "agent", createdAt: T, token: "plain" }] })), "forbidden");
  assert.ok(validateAgents({ actors: [{ ...agent, permissions: ["read", "propose", "review"] }], defaultAgentPermissions: ["read"] }));
});

test("agents.json accepts a token expiry timestamp and rejects a bad one", () => {
  const actor = { id: "human:ana", kind: "human", createdAt: T, tokenHash: `sha256:${"a".repeat(64)}` };
  assert.ok(validateAgents({ actors: [{ ...actor, tokenExpiresAt: T }] }));
  assert.ok(failures(() => validateAgents({ actors: [{ ...actor, tokenExpiresAt: "next spring" }] })).some((entry) => entry.path === "actors[0].tokenExpiresAt"));
});

test("project schemaVersion", () => {
  const fields = failures(() => validateProject({ ...fixture("project.json"), schemaVersion: 2 }));
  hasFailure(fields, "schemaVersion", "enum");
});

const finding = (extra = {}) => ({
  id: "FIND-0001", type: "finding", title: "ambiguity: Vague term", statement: "Vague term 'quickly' has no measurable limit.",
  status: "proposed", source: "inferred", confidence: 0.6, version: 1,
  createdAt: T, updatedAt: T, createdBy: owner, updatedBy: owner,
  category: "ambiguity", severity: "medium", targets: ["doc:docs/requirements.md#REQ-130"], detector: "review.vague-term",
  state: "open", resolution: null, resolutionRationale: null, fingerprint: `sha256:${"b".repeat(64)}`, ...extra
});

test("finding accepts doc target", () => {
  assert.ok(validateItem(finding()));
});

test("finding rejects bad target", () => {
  hasFailure(failures(() => validateItem(finding({ targets: ["docs/requirements.md"] }))), "targets[0]", "pattern");
});
