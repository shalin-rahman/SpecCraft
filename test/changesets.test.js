import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createSpecService } from "../src/spec-service.js";
import {
  AGENT_A, AGENT_B, FIXED_CLOCK, FIXED_TIME, HUMAN, auditCount, copyFixture, snapshotSpec, writeAgents
} from "./helpers/spec-fixture.js";

const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

async function setup() {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  const as = (actor) => createSpecService({ root: dir, clock: FIXED_CLOCK, actor });
  return { dir, human: as(HUMAN), agentA: as(AGENT_A), agentB: as(AGENT_B) };
}

const rejectsWith = (promise, code, check) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code, error.message);
  check?.(error);
  return true;
});

const field = (error) => error.details.fields?.[0] ?? {};
const read = (dir, ...parts) => readFile(join(dir, ".spec", ...parts), "utf8");

const requirement = (extra = {}) => ({
  type: "requirement", title: "Officer list", statement: "Only branch managers count as authorized officers.",
  kind: "functional", priority: "low", ...extra
});

const updateOp = (statement, baseVersion = 2) => ({ op: "update", target: "REQ-0001", baseVersion, patch: { statement } });

test("draft updates in place", async () => {
  const { human } = await setup();
  await human.createItem(requirement());
  const { result, auditRecord } = await human.updateItem("REQ-0005", { title: "New" });
  assert.equal(result.changeset, null);
  assert.equal(result.item.title, "New");
  assert.equal(result.item.version, 2);
  assert.equal(auditRecord.operation, "item.update");
});

test("agent edits only its own", async () => {
  const { agentA, human } = await setup();
  await human.createItem(requirement());
  await rejectsWith(agentA.updateItem("REQ-0005", { title: "Mine now" }), "PERMISSION_DENIED");
});

test("read-only patch field", async () => {
  const { human } = await setup();
  await human.createItem(requirement());
  await rejectsWith(human.updateItem("REQ-0005", { status: "approved" }), "VALIDATION_FAILED",
    (error) => assert.equal(field(error).rule, "consistency"));
});

test("empty patch", async () => {
  const { human } = await setup();
  await rejectsWith(human.updateItem("REQ-0001", {}), "VALIDATION_FAILED", (error) => {
    assert.equal(field(error).rule, "required");
    assert.equal(field(error).path, "patch");
  });
});

test("approved edit opens change set", async () => {
  const { dir, human } = await setup();
  const before = await read(dir, "items", "requirement", "REQ-0001.json");
  const { result, writes, auditRecord } = await human.updateItem("REQ-0001", { statement: "A member may close membership after officer approval." });
  assert.equal(result.changeset.id, "CS-0001");
  assert.equal(result.changeset.status, "open");
  assert.equal(result.changeset.operations.length, 1);
  assert.equal(result.changeset.operations[0].op, "update");
  assert.equal(result.changeset.operations[0].baseVersion, 2);
  assert.equal(result.item.version, 2);
  assert.deepEqual(writes, [
    { path: ".spec/project.json", action: "update" },
    { path: ".spec/changesets/CS-0001.json", action: "create" }
  ]);
  assert.equal(await read(dir, "items", "requirement", "REQ-0001.json"), before);
  assert.equal(auditRecord.operation, "changeset.create");
});

test("deprecated cannot update", async () => {
  const { human } = await setup();
  await human.transition("REQ-0002", { action: "deprecate", rationale: "Replaced" });
  await rejectsWith(human.updateItem("REQ-0002", { title: "x" }), "INVALID_TRANSITION");
});

test("create needs rationale", async () => {
  const { human } = await setup();
  await rejectsWith(human.createChangeset({ title: "x", rationale: "", operations: [updateOp("New")] }), "RATIONALE_REQUIRED");
});

test("stale base at create", async () => {
  const { human } = await setup();
  await rejectsWith(human.createChangeset({ title: "x", rationale: "y", operations: [updateOp("New", 1)] }), "VERSION_CONFLICT",
    (error) => assert.equal(error.details.currentVersion, 2));
});

test("apply updates item", async () => {
  const { dir, human } = await setup();
  await human.updateItem("REQ-0001", { statement: "Updated statement." });
  const count = await auditCount(dir);
  const { result, auditRecord } = await human.applyChangeset("CS-0001");
  const { item } = await human.getItem("REQ-0001");
  assert.equal(item.version, 3);
  assert.equal(item.statement, "Updated statement.");
  assert.equal(item.history.at(-1).action, "changeset-apply");
  assert.equal(item.history.at(-1).changeset, "CS-0001");
  assert.equal(result.changeset.status, "applied");
  assert.deepEqual(result.changeset.appliedBy, HUMAN);
  assert.equal(result.changeset.appliedAt, FIXED_TIME);
  assert.equal(await auditCount(dir), count + 1);
  assert.equal(auditRecord.operation, "changeset.apply");
  assert.equal(auditRecord.details.outcome, "applied");
  assert.deepEqual(auditRecord.details.updated, ["REQ-0001"]);
});

test("agent cannot apply", async () => {
  const { agentA, human } = await setup();
  await human.updateItem("REQ-0001", { statement: "Updated statement." });
  await rejectsWith(agentA.applyChangeset("CS-0001"), "HUMAN_APPROVAL_REQUIRED");
});

test("conflict on apply", async () => {
  const { dir, human } = await setup();
  await human.updateItem("REQ-0001", { statement: "First edit." });
  await human.updateItem("REQ-0001", { statement: "Second edit." });
  await human.applyChangeset("CS-0001");

  const before = await snapshotSpec(dir);
  await rejectsWith(human.applyChangeset("CS-0002", { dryRun: true }), "VERSION_CONFLICT");
  assert.deepEqual(await snapshotSpec(dir), before, "dry-run conflict writes nothing");

  const count = await auditCount(dir);
  await rejectsWith(human.applyChangeset("CS-0002"), "VERSION_CONFLICT",
    (error) => assert.deepEqual(error.details.conflicts[0], { target: "REQ-0001", baseVersion: 2, currentVersion: 3 }));
  const stored = JSON.parse(await read(dir, "changesets", "CS-0002.json"));
  assert.equal(stored.status, "conflicted");
  assert.equal(await auditCount(dir), count + 1);
  const { records } = await human.readAudit({ target: "CS-0002" });
  assert.equal(records.at(-1).details.outcome, "conflicted");
});

test("apply create and link", async () => {
  const { human } = await setup();
  await human.createChangeset({
    title: "Add officer list", rationale: "Officers asked for it",
    operations: [
      { op: "create", item: requirement({ evidence: ["EVD-0001"] }) },
      { op: "link", link: { from: "REQ-0001", to: "REQ-0005", type: "depends-on", evidence: ["EVD-0001"] } }
    ]
  });
  const { result, auditRecord } = await human.applyChangeset("CS-0001");
  assert.deepEqual(result.created, ["REQ-0005", "LINK-0008"]);
  assert.deepEqual(auditRecord.details.created, ["REQ-0005", "LINK-0008"]);
  const { item } = await human.getItem("REQ-0005");
  assert.equal(item.status, "approved");
  assert.equal(item.reviews.at(-1).verdict, "approve");
  assert.equal(item.reviews.at(-1).comment, "Officers asked for it");
  assert.equal((await human.getLink("LINK-0008")).link.status, "approved");
});

test("create op needs evidence", async () => {
  const { dir, human } = await setup();
  await human.createChangeset({ title: "Add", rationale: "Needed", operations: [{ op: "create", item: requirement({ evidence: [] }) }] });
  const before = await snapshotSpec(dir);
  await rejectsWith(human.applyChangeset("CS-0001"), "EVIDENCE_REQUIRED", (error) => assert.equal(error.details.operation, 0));
  assert.deepEqual(await snapshotSpec(dir), before);
});

test("applied cannot reapply", async () => {
  const { human } = await setup();
  await human.updateItem("REQ-0001", { statement: "Updated statement." });
  await human.applyChangeset("CS-0001");
  await rejectsWith(human.applyChangeset("CS-0001"), "INVALID_TRANSITION");
});

test("self review of change set", async () => {
  const { dir, agentA } = await setup();
  await writeAgents(dir, { "agent-a": ["read", "propose", "review"] });
  await agentA.createChangeset({ title: "Edit", rationale: "Clearer", operations: [updateOp("Clearer.")] });
  await rejectsWith(agentA.reviewChangeset("CS-0001", { verdict: "approve", comment: "fine" }), "SELF_REVIEW_FORBIDDEN");
});

test("agent cannot reject change set", async () => {
  const { dir, agentA, agentB } = await setup();
  await writeAgents(dir, { "agent-b": ["read", "propose", "review"] });
  await agentA.createChangeset({ title: "Edit", rationale: "Clearer", operations: [updateOp("Clearer.")] });
  await rejectsWith(agentB.reviewChangeset("CS-0001", { verdict: "reject", comment: "no" }), "HUMAN_APPROVAL_REQUIRED");
  const { result } = await agentB.reviewChangeset("CS-0001", { verdict: "approve", comment: "Reads better" });
  assert.equal(result.review.advisory, true);
  assert.equal(result.changeset.status, "open");
});

test("human reject needs comment", async () => {
  const { agentA, human } = await setup();
  await agentA.createChangeset({ title: "Edit", rationale: "Clearer", operations: [updateOp("Clearer.")] });
  await rejectsWith(human.reviewChangeset("CS-0001", { verdict: "reject", comment: "" }), "RATIONALE_REQUIRED");
  const { result, auditRecord } = await human.reviewChangeset("CS-0001", { verdict: "reject", comment: "Not needed" });
  assert.equal(result.changeset.status, "rejected");
  assert.equal(auditRecord.operation, "changeset.review");
});
