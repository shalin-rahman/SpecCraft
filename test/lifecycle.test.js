import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { ACTIONS, applyTransition, canTransition, initialStatus, toGraphReviewState } from "../src/lifecycle.js";
import { createSpecService } from "../src/spec-service.js";
import { STATUSES } from "../src/spec-schema.js";
import {
  AGENT_A, AGENT_B, FIXED_CLOCK, FIXED_TIME, HUMAN, SYSTEM, auditCount, copyFixture, snapshotSpec, writeAgents
} from "./helpers/spec-fixture.js";

const rejectsWith = (promise, code, check) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code, error.message);
  check?.(error);
  return true;
});

const throwsWith = (fn, code, check) => assert.throws(fn, (error) => {
  assert.equal(error.code, code, error.message);
  check?.(error);
  return true;
});

function proposedItem(extra = {}) {
  return {
    id: "REQ-0009", type: "requirement", title: "T", statement: "S", status: "proposed", source: "inferred", confidence: 0.5,
    kind: "functional", priority: "low", version: 1, tags: [], evidence: ["EVD-0001"], reviews: [],
    history: [{ action: "create", actor: AGENT_A, at: FIXED_TIME, version: 1, changeset: null }],
    createdAt: FIXED_TIME, createdBy: AGENT_A, updatedAt: FIXED_TIME, updatedBy: AGENT_A, ...extra
  };
}

describe("lifecycle rules", () => {
  test("allowed moves", () => {
    let cases = 0;
    for (const [action, { from }] of Object.entries(ACTIONS)) {
      for (const status of STATUSES) {
        assert.equal(canTransition(status, action), from.includes(status), `${action} from ${status}`);
        cases += 1;
      }
    }
    assert.equal(cases, 25);
    assert.equal(canTransition("draft", "bogus"), false);
  });

  test("initial status", () => {
    assert.equal(initialStatus({ source: "human", actor: HUMAN }), "draft");
    assert.equal(initialStatus({ source: "imported", actor: HUMAN }), "proposed");
    assert.equal(initialStatus({ source: "inferred", actor: AGENT_A }), "proposed");
    assert.equal(initialStatus({ source: "reverse-engineered", actor: SYSTEM }), "proposed");
  });

  test("applyTransition is pure", () => {
    const item = proposedItem();
    const copy = structuredClone(item);
    applyTransition(item, { action: "approve", actor: HUMAN, rationale: "ok", at: FIXED_TIME });
    assert.deepEqual(item, copy);
  });

  test("approve adds review and history", () => {
    const item = proposedItem();
    const next = applyTransition(item, { action: "approve", actor: HUMAN, rationale: "Matches docs", at: FIXED_TIME });
    assert.equal(next.status, "approved");
    assert.equal(next.reviews.length, 1);
    assert.deepEqual(next.reviews[0], { reviewer: HUMAN, verdict: "approve", comment: "Matches docs", at: FIXED_TIME, advisory: false });
    assert.equal(next.history.at(-1).action, "approve");
    assert.equal(next.history.at(-1).version, item.version + 1);
  });

  test("agent cannot approve", () => {
    throwsWith(() => applyTransition(proposedItem(), { action: "approve", actor: AGENT_A, rationale: "x" }), "HUMAN_APPROVAL_REQUIRED");
  });

  test("human-only before status", () => {
    throwsWith(() => applyTransition(proposedItem({ status: "draft" }), { action: "deprecate", actor: AGENT_A, rationale: "x" }),
      "HUMAN_APPROVAL_REQUIRED");
  });

  test("blank rationale", () => {
    throwsWith(() => applyTransition(proposedItem(), { action: "approve", actor: HUMAN, rationale: "   " }), "RATIONALE_REQUIRED");
  });

  test("bad move", () => {
    throwsWith(() => applyTransition(proposedItem({ status: "draft" }), { action: "approve", actor: HUMAN, rationale: "x" }),
      "INVALID_TRANSITION", (error) => assert.deepEqual(error.details, { id: "REQ-0009", status: "draft", action: "approve" }));
  });

  test("graph mapping", () => {
    assert.deepEqual(STATUSES.map((status) => toGraphReviewState(status)), ["candidate", "proposed", "approved", "deprecated", "rejected"]);
    assert.equal(toGraphReviewState("approved", { verification: "stale" }), "stale");
    assert.throws(() => toGraphReviewState("bogus"), TypeError);
  });
});

describe("service transitions", () => {
  const cleanups = [];
  after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

  async function setup() {
    const { dir, cleanup } = await copyFixture();
    cleanups.push(cleanup);
    const as = (actor) => createSpecService({ root: dir, clock: FIXED_CLOCK, actor });
    return { dir, as, human: as(HUMAN), agentA: as(AGENT_A), agentB: as(AGENT_B) };
  }

  const requirement = (extra = {}) => ({
    type: "requirement", title: "Officer list", statement: "Only branch managers count as authorized officers.",
    kind: "functional", priority: "low", ...extra
  });

  test("AC-12 non-human approve writes nothing", async () => {
    const { dir, agentA } = await setup();
    const { result } = await agentA.createItem(requirement());
    assert.equal(result.item.id, "REQ-0005");
    assert.equal(result.item.status, "proposed");
    const before = await snapshotSpec(dir);
    const count = await auditCount(dir);
    await rejectsWith(agentA.transition("REQ-0005", { action: "approve", rationale: "ok", evidence: ["EVD-0001"] }), "HUMAN_APPROVAL_REQUIRED");
    assert.deepEqual(await snapshotSpec(dir), before);
    assert.equal(await auditCount(dir), count);
  });

  test("human approves with evidence", async () => {
    const { dir, agentA, human } = await setup();
    await agentA.createItem(requirement());
    const { result, auditRecord } = await human.transition("REQ-0005", { action: "approve", rationale: "Matches docs", evidence: ["EVD-0001"] });
    assert.equal(result.item.status, "approved");
    assert.equal(result.item.version, 2);
    assert.ok(result.item.evidence.includes("EVD-0001"));
    assert.equal(auditRecord.operation, "item.transition");
    assert.equal(auditRecord.details.action, "approve");
    assert.equal(await auditCount(dir), 2);
  });

  test("approve without evidence", async () => {
    const { human } = await setup();
    await human.createItem(requirement());
    await human.transition("REQ-0005", { action: "propose" });
    await rejectsWith(human.transition("REQ-0005", { action: "approve", rationale: "ok" }), "EVIDENCE_REQUIRED");
  });

  test("approve with rejected evidence only", async () => {
    const { agentA, human } = await setup();
    const { result } = await agentA.addEvidence({ kind: "code", locator: { path: "src/routes.js", startLine: 6, endLine: 6 } });
    assert.equal(result.item.id, "EVD-0007");
    await human.transition("EVD-0007", { action: "reject", rationale: "Wrong route" });
    await human.createItem(requirement());
    await human.transition("REQ-0005", { action: "propose" });
    await rejectsWith(human.transition("REQ-0005", { action: "approve", rationale: "ok", evidence: ["EVD-0007"] }), "EVIDENCE_REQUIRED");
  });

  test("approve with missing evidence id", async () => {
    const { dir, agentA, human } = await setup();
    await agentA.createItem(requirement());
    const before = await snapshotSpec(dir);
    await rejectsWith(human.transition("REQ-0005", { action: "approve", rationale: "ok", evidence: ["EVD-0099"] }), "NOT_FOUND",
      (error) => assert.equal(error.details.id, "EVD-0099"));
    assert.deepEqual(await snapshotSpec(dir), before);
  });

  test("check order", async () => {
    const { agentA, human } = await setup();
    await human.createItem(requirement());
    await rejectsWith(agentA.transition("REQ-0005", { action: "approve", rationale: "ok" }), "HUMAN_APPROVAL_REQUIRED");
    await rejectsWith(human.transition("REQ-0005", { action: "approve", rationale: "ok" }), "INVALID_TRANSITION");
    await human.transition("REQ-0005", { action: "propose" });
    await rejectsWith(human.transition("REQ-0005", { action: "approve", rationale: "" }), "EVIDENCE_REQUIRED");
    await rejectsWith(human.transition("REQ-0005", { action: "approve", rationale: "", evidence: ["EVD-0001"] }), "RATIONALE_REQUIRED");
  });

  test("agent approve on missing id returns HUMAN_APPROVAL_REQUIRED", async () => {
    const { dir, agentA } = await setup();
    const before = await snapshotSpec(dir);
    await rejectsWith(agentA.transition("REQ-0099", { action: "approve", rationale: "ok" }), "HUMAN_APPROVAL_REQUIRED");
    assert.deepEqual(await snapshotSpec(dir), before);
  });

  test("human approve on missing id returns NOT_FOUND", async () => {
    const { human } = await setup();
    await rejectsWith(human.transition("REQ-0099", { action: "approve", rationale: "ok" }), "NOT_FOUND",
      (error) => assert.equal(error.details.id, "REQ-0099"));
  });

  test("human approves own item", async () => {
    const { human } = await setup();
    await human.createItem(requirement({ evidence: ["EVD-0001"] }));
    await human.transition("REQ-0005", { action: "propose" });
    const { result } = await human.transition("REQ-0005", { action: "approve", rationale: "Mine and correct" });
    assert.equal(result.item.status, "approved");
  });

  test("agent proposes own draft only", async () => {
    const { agentA, human } = await setup();
    await human.createItem(requirement());
    await rejectsWith(agentA.transition("REQ-0005", { action: "propose" }), "PERMISSION_DENIED");
  });

  test("reject and rework", async () => {
    const { agentA, human } = await setup();
    await agentA.createItem(requirement());
    const rejected = await human.transition("REQ-0005", { action: "reject", rationale: "Too vague" });
    assert.equal(rejected.result.item.status, "rejected");
    assert.equal(rejected.result.item.reviews.at(-1).verdict, "reject");
    const reworked = await agentA.transition("REQ-0005", { action: "rework" });
    assert.equal(reworked.result.item.status, "draft");
  });

  test("deprecate approved", async () => {
    const { human } = await setup();
    const { result } = await human.transition("REQ-0002", { action: "deprecate", rationale: "Replaced" });
    assert.equal(result.item.status, "deprecated");
    await rejectsWith(human.transition("REQ-0002", { action: "deprecate", rationale: "Again" }), "INVALID_TRANSITION");
  });

  test("AC-13 self review", async () => {
    const { dir, agentA } = await setup();
    await writeAgents(dir, { "agent-a": ["read", "propose", "review"] });
    await agentA.createItem(requirement());
    const before = await snapshotSpec(dir);
    await rejectsWith(agentA.addReview("REQ-0005", { verdict: "approve", comment: "looks fine" }), "SELF_REVIEW_FORBIDDEN",
      (error) => assert.deepEqual(error.details, { id: "REQ-0005", actor: "agent-a" }));
    assert.deepEqual(await snapshotSpec(dir), before);
  });

  test("advisory review", async () => {
    const { dir, agentA, agentB } = await setup();
    await writeAgents(dir, { "agent-b": ["read", "propose", "review"] });
    await agentA.createItem(requirement());
    const { result, auditRecord } = await agentB.addReview("REQ-0005", { verdict: "request-changes", comment: "Name the officers." });
    assert.equal(result.review.advisory, true);
    assert.equal(result.item.status, "proposed");
    assert.equal(result.item.version, 2);
    assert.equal(auditRecord.operation, "item.review");
  });

  test("review needs permission", async () => {
    const { agentA, agentB } = await setup();
    await agentA.createItem(requirement());
    await rejectsWith(agentB.addReview("REQ-0005", { verdict: "comment", comment: "hi" }), "PERMISSION_DENIED");
  });

  test("history cap", async () => {
    const { human } = await setup();
    await human.createItem(requirement());
    for (let index = 0; index < 55; index += 1) {
      await human.addReview("REQ-0005", { verdict: "comment", comment: `note ${index}` });
    }
    const { item } = await human.getItem("REQ-0005");
    assert.equal(item.history.length, 50);
    assert.equal(item.history.at(-1).version, 56);
  });
});
