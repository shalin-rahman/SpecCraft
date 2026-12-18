// Spec 012 T009-T011 and T013: reviewSpec, listFindings, resolveFinding and the LLM pass.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSpecService } from "../src/spec-service.js";
import {
  AGENT_A, AGENT_B, FIXED_CLOCK, HUMAN, auditCount, copyFixture, snapshotSpec, writeAgents
} from "./helpers/spec-fixture.js";

const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

const DOC = "docs/requirements.md";
const ref = (id) => `doc:${DOC}#${id}`;
const AC05 = { paths: [DOC] };

async function setup({ fetchImpl } = {}) {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  const as = (actor) => createSpecService({ root: dir, clock: FIXED_CLOCK, actor, fetchImpl });
  return { dir, as, human: as(HUMAN) };
}

const rejectsWith = (promise, code, check) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code, error.message);
  check?.(error);
  return true;
});

const field = (error) => error.details.fields?.[0] ?? {};

async function editProject(dir, change) {
  const path = join(dir, ".spec", "project.json");
  const project = JSON.parse(await readFile(path, "utf8"));
  change(project);
  await writeFile(path, `${JSON.stringify(project, null, 2)}\n`);
}

async function findingFiles(dir) {
  try {
    return await readdir(join(dir, ".spec", "items", "finding"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

describe("reviewSpec", () => {
  test("AC-05 review of requirements doc", async () => {
    const { human, dir } = await setup();
    const before = await auditCount(dir);
    const { result, auditRecord } = await human.reviewSpec(AC05);
    const has = (detector, targets) => result.findings.some((finding) =>
      finding.detector === detector && targets.every((target) => finding.targets.includes(target)));
    assert.ok(has("review.vague-term", [ref("REQ-130")]));
    assert.ok(has("review.missing-actor", [ref("REQ-140")]));
    assert.ok(has("review.missing-acceptance-criteria", [ref("REQ-140")]));
    assert.equal(result.findings.filter((finding) => finding.detector === "review.contradiction").length, 1);
    assert.ok(has("review.contradiction", [ref("REQ-104"), ref("REQ-121")]));
    for (const finding of result.findings) {
      assert.ok(finding.category && finding.severity && finding.targets.length >= 1 && finding.suggestedFix, finding.id);
      assert.ok(finding.evidence.length >= 1, finding.id);
      for (const id of finding.evidence) assert.equal((await human.getItem(id)).item.kind, "doc");
    }
    assert.equal(result.counts.created, 8);
    assert.deepEqual(result.counts.bySeverity, { info: 0, low: 0, medium: 7, high: 1, critical: 0 });
    assert.deepEqual(result.counts.byCategory, { ambiguity: 2, incompleteness: 5, contradiction: 1 });
    assert.equal(result.findings[0].severity, "high");
    assert.equal(await auditCount(dir), before + 1);
    assert.equal(auditRecord.operation, "review.run");
    assert.equal(auditRecord.target, "*");
    assert.equal(auditRecord.details.created.length, 8);
  });

  test("doc evidence points at section", async () => {
    const { human } = await setup();
    const { result } = await human.reviewSpec(AC05);
    const vague = result.findings.find((finding) => finding.detector === "review.vague-term");
    const { item } = await human.getItem(vague.evidence[0]);
    assert.equal(item.locator.path, DOC);
    assert.equal(item.locator.startLine, 9);
  });

  test("second run writes nothing", async () => {
    const { human, dir } = await setup();
    await human.reviewSpec(AC05);
    const before = await snapshotSpec(dir);
    const second = await human.reviewSpec(AC05);
    assert.equal(second.result.counts.unchanged, 8);
    assert.equal(second.result.counts.created, 0);
    assert.deepEqual(second.writes, []);
    assert.equal(second.auditRecord, null);
    assert.deepEqual(await snapshotSpec(dir), before);
  });

  test("fixing REQ-140 auto-resolves", async () => {
    const { human, dir } = await setup();
    await human.reviewSpec(AC05);
    const path = join(dir, DOC);
    const text = (await readFile(path, "utf8")).replace("A statement is generated every month.",
      "The system sends each member a statement every month.\nGiven a member, When the month ends, Then a statement is sent.");
    await writeFile(path, text);
    const { result } = await human.reviewSpec(AC05);
    assert.equal(result.counts.autoResolved, 2);
    const resolved = (await human.listFindings({ state: "resolved" })).findings;
    assert.equal(resolved.length, 2);
    for (const finding of resolved) {
      assert.deepEqual(finding.targets, [ref("REQ-140")]);
      assert.equal(finding.resolution, "fixed");
    }
  });

  test("dry run writes nothing", async () => {
    const { human, dir } = await setup();
    const before = await snapshotSpec(dir);
    const { result, writes, auditRecord } = await human.reviewSpec(AC05, { dryRun: true });
    assert.deepEqual(result.findings.map((finding) => finding.id).sort(),
      Array.from({ length: 8 }, (_, index) => `FIND-000${index + 1}`));
    assert.ok(writes.some((write) => write.path === ".spec/items/finding/FIND-0001.json"));
    assert.equal(auditRecord, null);
    assert.deepEqual(await findingFiles(dir), []);
    assert.deepEqual(await snapshotSpec(dir), before);
  });

  test("stored items review", async () => {
    const { human } = await setup();
    const { result } = await human.reviewSpec({});
    assert.deepEqual(result.scores.map((score) => score.target), ["API-0001", "REQ-0001", "REQ-0002", "REQ-0003", "REQ-0004", "RULE-0001", "WF-0001"]);
    for (const score of result.scores) {
      for (const key of ["clarity", "completeness", "consistency", "traceability"]) {
        const value = score[key];
        assert.ok(value === null || (value >= 0 && value <= 1), `${score.target}.${key}`);
      }
    }
  });

  test("whole-store run keeps doc findings open", async () => {
    const { human } = await setup();
    await human.reviewSpec(AC05);
    const { result } = await human.reviewSpec({});
    assert.equal(result.counts.autoResolved, 0);
    assert.equal((await human.listFindings({ target: ref("REQ-140") })).findings.length, 2);
  });

  test("ids scope", async () => {
    const { human } = await setup();
    assert.equal((await human.reviewSpec({ ids: ["REQ-0001"] })).result.scope.itemCount, 1);
    await rejectsWith(human.reviewSpec({ ids: ["REQ-9999"] }), "NOT_FOUND", (error) => assert.equal(error.details.id, "REQ-9999"));
  });

  test("path errors", async () => {
    const { human, dir } = await setup();
    await rejectsWith(human.reviewSpec({ paths: ["../x.md"] }), "PATH_OUTSIDE_ROOT");
    await rejectsWith(human.reviewSpec({ paths: ["docs/none.md"] }), "NOT_FOUND");
    await editProject(dir, (project) => { project.settings.scan.maxFileBytes = 1024; });
    await writeFile(join(dir, "docs", "big.md"), `## REQ-1 Big\n${"x".repeat(2048)}\n`);
    await rejectsWith(human.reviewSpec({ paths: ["docs/big.md"] }), "PAYLOAD_TOO_LARGE");
  });

  test("bad input", async () => {
    const { human } = await setup();
    await rejectsWith(human.reviewSpec({ paths: "docs" }), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "paths"));
    await rejectsWith(human.reviewSpec({ llm: "yes" }), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "llm"));
  });

  test("agent needs propose", async () => {
    const { as, dir, human } = await setup();
    await writeAgents(dir, { "agent-a": ["read"], "agent-b": ["read", "propose"] });
    await rejectsWith(as(AGENT_A).reviewSpec(AC05), "PERMISSION_DENIED");
    const { result } = await as(AGENT_B).reviewSpec(AC05);
    const vague = result.findings.find((finding) => finding.detector === "review.vague-term");
    assert.equal((await human.getItem(vague.evidence[0])).item.status, "proposed");
  });

  test("idempotent replay", async () => {
    const { human, dir } = await setup();
    const before = await auditCount(dir);
    const first = await human.reviewSpec(AC05, { idempotencyKey: "review-1" });
    const second = await human.reviewSpec(AC05, { idempotencyKey: "review-1" });
    assert.deepEqual(second, first);
    assert.equal(await auditCount(dir), before + 1);
  });

  test("no network without llm", async () => {
    const { human } = await setup({ fetchImpl: () => { throw new Error("network used"); } });
    await human.reviewSpec(AC05);
    await human.reviewSpec({});
  });

  test("empty store and no paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "speccraft-empty-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const human = createSpecService({ root: dir, clock: FIXED_CLOCK, actor: HUMAN });
    await human.init({ name: "empty" });
    const { result, writes, auditRecord } = await human.reviewSpec({});
    assert.deepEqual(result.findings, []);
    assert.deepEqual(writes, []);
    assert.equal(auditRecord, null);
  });
});

describe("listFindings", () => {
  async function reviewed() {
    const context = await setup();
    await context.human.reviewSpec(AC05);
    return context;
  }

  test("default lists open", async () => {
    const { human } = await reviewed();
    const { findings, counts, nextCursor } = await human.listFindings();
    assert.equal(findings.length, 8);
    assert.deepEqual(findings.map((finding) => finding.id), [...findings.map((finding) => finding.id)].sort());
    assert.equal(counts.medium, 7);
    assert.equal(counts.high, 1);
    assert.equal(nextCursor, null);
    assert.equal(findings[0].resolution, null);
    assert.ok(findings[0].updatedAt);
  });

  test("severity at or above", async () => {
    const { human } = await reviewed();
    const { findings, counts } = await human.listFindings({ severity: "high" });
    assert.equal(findings.length, 1);
    assert.deepEqual(counts, { info: 0, low: 0, medium: 0, high: 1, critical: 0 });
  });

  test("target filter", async () => {
    const { human } = await reviewed();
    assert.equal((await human.listFindings({ target: ref("REQ-140") })).findings.length, 2);
  });

  test("paging", async () => {
    const { human } = await reviewed();
    const first = await human.listFindings({ limit: 3 });
    assert.equal(first.findings.length, 3);
    assert.equal(first.nextCursor, "FIND-0003");
    assert.equal(first.counts.medium + first.counts.high, 8);
    const second = await human.listFindings({ limit: 3, cursor: first.nextCursor });
    assert.equal(second.findings[0].id, "FIND-0004");
  });

  test("bad filter", async () => {
    const { human } = await reviewed();
    await rejectsWith(human.listFindings({ state: "closed" }), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "state"));
    await rejectsWith(human.listFindings({ limit: 0 }), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "limit"));
    await rejectsWith(human.listFindings({ category: "vague" }), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "category"));
  });
});

describe("resolveFinding", () => {
  async function reviewed() {
    const context = await setup();
    await writeAgents(context.dir, { "agent-a": ["read", "propose"], "agent-b": ["read", "review"] });
    await context.human.reviewSpec(AC05);
    return context;
  }

  test("id must be FIND", async () => {
    const { human } = await reviewed();
    await rejectsWith(human.resolveFinding("REQ-0001", { resolution: "fixed", rationale: "x" }), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).path, "id"));
  });

  test("missing finding", async () => {
    const { human } = await reviewed();
    await rejectsWith(human.resolveFinding("FIND-9999", { resolution: "fixed", rationale: "x" }), "NOT_FOUND");
  });

  test("bad resolution", async () => {
    const { human } = await reviewed();
    await rejectsWith(human.resolveFinding("FIND-0001", { resolution: "wont-fix", rationale: "x" }), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).path, "resolution"));
  });

  test("agent fixed refused", async () => {
    const { as, human } = await reviewed();
    await rejectsWith(as(AGENT_A).resolveFinding("FIND-0001", { resolution: "fixed", rationale: "Done" }), "HUMAN_APPROVAL_REQUIRED");
    await rejectsWith(as(AGENT_B).resolveFinding("FIND-0001", { resolution: "fixed", rationale: "Done" }), "HUMAN_APPROVAL_REQUIRED");
    const { result } = await human.resolveFinding("FIND-0001", { resolution: "fixed", rationale: "Done" });
    assert.equal(result.item.state, "resolved");
  });

  test("agent accepted-risk refused", async () => {
    const { as } = await reviewed();
    await rejectsWith(as(AGENT_B).resolveFinding("FIND-0001", { resolution: "accepted-risk", rationale: "Fine" }), "HUMAN_APPROVAL_REQUIRED");
  });

  test("already resolved", async () => {
    const { human } = await reviewed();
    await human.resolveFinding("FIND-0001", { resolution: "false-positive", rationale: "Not a conflict" });
    await rejectsWith(human.resolveFinding("FIND-0001", { resolution: "fixed", rationale: "x" }), "INVALID_TRANSITION",
      (error) => assert.deepEqual(error.details, { id: "FIND-0001", state: "resolved", action: "resolve" }));
  });

  test("blank rationale", async () => {
    const { human } = await reviewed();
    await rejectsWith(human.resolveFinding("FIND-0001", { resolution: "fixed", rationale: "  " }), "RATIONALE_REQUIRED");
  });

  test("human resolves", async () => {
    const { human, dir } = await reviewed();
    const before = await auditCount(dir);
    const { result, auditRecord } = await human.resolveFinding("FIND-0002", { resolution: "accepted-risk", rationale: "Marketing text" });
    assert.equal(result.item.state, "resolved");
    assert.equal(result.item.resolution, "accepted-risk");
    assert.equal(result.item.resolutionRationale, "Marketing text");
    assert.equal(result.item.version, 2);
    assert.equal(auditRecord.operation, "finding.resolve");
    assert.deepEqual(auditRecord.details, { resolution: "accepted-risk" });
    assert.equal(await auditCount(dir), before + 1);
    const last = result.item.history.at(-1);
    assert.equal(last.action, "resolve");
    assert.deepEqual(last.actor, HUMAN);
  });

  test("accepted-risk is not reopened", async () => {
    const { human } = await reviewed();
    const vague = (await human.listFindings({ category: "ambiguity" })).findings[0];
    await human.resolveFinding(vague.id, { resolution: "accepted-risk", rationale: "Marketing text" });
    const { result } = await human.reviewSpec(AC05);
    assert.equal(result.counts.suppressed, 1);
    assert.equal((await human.getItem(vague.id)).item.state, "resolved");
  });

  test("no store", async () => {
    const dir = await mkdtemp(join(tmpdir(), "speccraft-nostore-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const human = createSpecService({ root: dir, clock: FIXED_CLOCK, actor: HUMAN });
    await rejectsWith(human.resolveFinding("FIND-0001", { resolution: "fixed", rationale: "x" }), "STORE_NOT_INITIALIZED");
    await rejectsWith(human.listFindings(), "STORE_NOT_INITIALIZED");
    await rejectsWith(human.reviewSpec(AC05), "STORE_NOT_INITIALIZED");
    assert.deepEqual(await readdir(dir), []);
  });
});

describe("LLM pass", () => {
  const LLM = {
    version: 1,
    providers: [{
      id: "local", kind: "ollama", endpoint: "http://localhost:11434/api/chat", allowedHosts: ["localhost"],
      allowLocal: true, priority: 0, model: "llama3"
    }]
  };

  function fakeFetch(content) {
    const bodies = [];
    const fetchImpl = async (url, init) => {
      bodies.push(init.body);
      return { ok: true, status: 200, json: async () => ({ message: { content } }) };
    };
    return { fetchImpl, bodies };
  }

  async function llmSetup(fetchImpl) {
    const context = await setup({ fetchImpl });
    await editProject(context.dir, (project) => { project.settings.llm = LLM; });
    return context;
  }

  test("llm findings are capped", async () => {
    const { fetchImpl } = fakeFetch('[{"category":"ambiguity","severity":"high","message":"m","suggestedFix":"f"}]');
    const { human } = await llmSetup(fetchImpl);
    const { result } = await human.reviewSpec({ ids: ["REQ-0001"], llm: true });
    const llm = result.findings.filter((finding) => finding.detector.startsWith("llm."));
    assert.equal(llm.length, 1);
    assert.equal(llm[0].detector, "llm.ambiguity");
    assert.equal(llm[0].severity, "medium");
    const { item } = await human.getItem(llm[0].id);
    assert.equal(item.source, "inferred");
    assert.equal(item.confidence, 0.6);
    assert.equal(item.evidence.length, 1);
    const evidence = (await human.getItem(item.evidence[0])).item;
    assert.equal(evidence.kind, "llm");
    assert.equal(evidence.title, "LLM review of REQ-0001");
    assert.equal(result.llm.providerId, "local");
    assert.equal(result.llm.findings, 1);
  });

  test("prompt is redacted", async () => {
    const { fetchImpl, bodies } = fakeFetch("[]");
    const { human } = await llmSetup(fetchImpl);
    const { result: { item } } = await human.createItem({
      type: "requirement", title: "Provider key", kind: "functional",
      statement: 'The member service calls the provider with token = "sk-abc123def456ghi789".'
    });
    await human.reviewSpec({ ids: [item.id], llm: true });
    assert.equal(bodies.length, 1);
    assert.ok(!bodies[0].includes("sk-abc123"), bodies[0]);
  });

  test("no provider config", async () => {
    const { human, dir } = await setup({ fetchImpl: () => { throw new Error("network used"); } });
    const before = await snapshotSpec(dir);
    await rejectsWith(human.reviewSpec({ ids: ["REQ-0001"], llm: true }), "PROVIDER_UNAVAILABLE",
      (error) => assert.equal(error.details.reason, "not-configured"));
    assert.deepEqual(await snapshotSpec(dir), before);
  });

  test("all providers fail", async () => {
    const { human, dir } = await llmSetup(async () => { throw new Error("connection refused"); });
    const before = await snapshotSpec(dir);
    await rejectsWith(human.reviewSpec({ ids: ["REQ-0001"], llm: true }), "PROVIDER_UNAVAILABLE",
      (error) => assert.equal(error.details.failures[0].providerId, "local"));
    assert.deepEqual(await snapshotSpec(dir), before);
  });

  test("bad llm output", async () => {
    const { fetchImpl } = fakeFetch("not json");
    const { human } = await llmSetup(fetchImpl);
    const { result } = await human.reviewSpec({ ids: ["REQ-0003"], llm: true });
    assert.ok(result.diagnostics.some((entry) => entry.code === "llm-invalid-output"));
    assert.ok(!result.findings.some((finding) => finding.detector.startsWith("llm.")));
    assert.ok(result.counts.created >= 1);
  });
});
