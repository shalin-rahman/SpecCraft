// Spec 013 T008: the reverse service method on the membership-app fixture (AC-06).
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateItem } from "../src/spec-schema.js";
import { createSpecService } from "../src/spec-service.js";
import {
  AGENT_A, FIXED_CLOCK, HUMAN, auditCount, copyFixture, snapshotSpec, writeAgents
} from "./helpers/spec-fixture.js";
import { expectedReverse } from "./helpers/reverse-fixture.js";

const SYSTEM = { id: "speccraft", kind: "system" };
const REOPEN_ROUTE = "api|src/routes.js#POST /members/:id/reopen";
const REOPEN_FUNCTION = "requirement|src/membership.js#reopenMembership";

async function withFixture(run) {
  const { dir, cleanup } = await copyFixture();
  try {
    await run(dir);
  } finally {
    await cleanup();
  }
}

const service = (dir, actor = HUMAN, extra = {}) => createSpecService({ root: dir, clock: FIXED_CLOCK, actor, ...extra });

function specError(code, check = () => true) {
  return (error) => {
    assert.equal(error.code, code, error.message);
    check(error);
    return true;
  };
}

const field = (error) => error.details.fields[0];

test("AC-06 candidates with evidence", () => withFixture(async (dir) => {
  const expected = await expectedReverse(dir);
  const svc = service(dir);
  const { result } = await svc.reverse({});
  const fixtureExpected = JSON.parse(await readFile(join(dir, "expected.json"), "utf8"));

  assert.ok(result.candidates.length >= fixtureExpected.reverse.minCandidates);
  assert.equal(result.candidates.length, expected.candidates);
  assert.equal(result.skipped.length, expected.skips);
  for (const candidate of result.candidates) assert.deepEqual(candidate.rejectedBefore, [], candidate.key);
  for (const [key, outcome] of expected.outcomes) {
    const candidate = result.candidates.find((entry) => entry.key === key);
    const skip = result.skipped.find((entry) => entry.key === key);
    if (outcome.type) {
      assert.ok(candidate, `${key} should be a candidate`);
      assert.equal(candidate.type, outcome.type, key);
      assert.equal(skip, undefined, key);
    } else {
      assert.equal(candidate, undefined, `${key} should be skipped`);
      assert.deepEqual({ reason: skip.reason, by: skip.by }, outcome, key);
    }
  }
  for (const route of fixtureExpected.reverse.routes) {
    const key = `api|src/routes.js#${route}`;
    const seen = result.candidates.filter((entry) => entry.key === key).length + result.skipped.filter((entry) => entry.key === key).length;
    assert.equal(seen, 1, key);
  }

  const items = {};
  for (const candidate of result.candidates) {
    const { item } = await svc.getItem(candidate.id);
    items[candidate.key] = item;
    assert.equal(item.status, "proposed");
    assert.equal(item.source, "reverse-engineered");
    assert.ok(item.confidence < 0.6);
    assert.deepEqual(item.createdBy, SYSTEM);
    const { item: evidence } = await svc.getItem(item.evidence[0]);
    assert.ok(evidence.locator.path && evidence.locator.startLine && evidence.locator.endLine, candidate.key);
    assert.match(evidence.contentHash, /^sha256:[0-9a-f]{64}$/);
  }

  assert.equal(items[REOPEN_ROUTE].path, "/members/{id}/reopen");
  assert.equal(items["api|src/routes.js#POST /members/:id/transactions"].path, "/members/{id}/transactions");
  assert.equal(items["api|src/routes.js#POST /members/:id/reopen"].confidence, 0.5);
  assert.equal(items["requirement|src/membership.js#requestClosure"].title, "Request closure");
  assert.equal(items["requirement|src/membership.js#requestClosure"].confidence, 0.4);
  const testSpec = items["test-spec|test/membership.test.js#closes a membership with zero balance"];
  assert.equal(testSpec.level, "unit");
  assert.equal(testSpec.confidence, 0.5);
  assert.deepEqual(testSpec.scenarios, [{
    id: "SC-1", given: "an active member with zero balance", when: "the member is closed", then: "the state is CLOSED"
  }]);
}));

test("evidence lines", () => withFixture(async (dir) => {
  const svc = service(dir);
  const { result } = await svc.reverse({});
  const locatorOf = async (key) => {
    const { item } = await svc.getItem(result.candidates.find((entry) => entry.key === key).id);
    return (await svc.getItem(item.evidence[0])).item.locator;
  };
  assert.deepEqual(await locatorOf(REOPEN_FUNCTION), {
    path: "src/membership.js", startLine: 13, endLine: 16, symbol: "reopenMembership"
  });
  assert.deepEqual(await locatorOf(REOPEN_ROUTE), {
    path: "src/routes.js", startLine: 6, endLine: 6, symbol: "POST /members/:id/reopen"
  });
}));

test("links proposed", () => withFixture(async (dir) => {
  const expected = await expectedReverse(dir);
  const svc = service(dir);
  const { result } = await svc.reverse({});
  assert.equal(result.links.length, expected.links);
  for (const candidate of result.candidates.filter((entry) => entry.linkId)) {
    const { link } = await svc.getLink(candidate.linkId);
    const { item } = await svc.getItem(candidate.id);
    assert.equal(link.from, candidate.id);
    assert.equal(link.status, "proposed");
    assert.equal(link.source, "reverse-engineered");
    assert.equal(link.confidence, item.confidence);
    assert.deepEqual(link.evidence, item.evidence);
    assert.deepEqual(link.createdBy, SYSTEM);
  }
}));

test("writes order", () => withFixture(async (dir) => {
  const expected = await expectedReverse(dir);
  const svc = service(dir);
  const { result, writes } = await svc.reverse({});
  assert.deepEqual(writes[0], { path: ".spec/project.json", action: "update" });
  assert.equal(writes.length, expected.writes);
  const order = [];
  const reused = new Set(result.evidence.filter((entry) => entry.deduplicated).map((entry) => entry.id));
  for (const candidate of result.candidates) {
    const { item } = await svc.getItem(candidate.id);
    if (!reused.has(item.evidence[0])) order.push(`.spec/items/evidence/${item.evidence[0]}.json`);
    order.push(`.spec/items/${item.type}/${item.id}.json`);
    if (candidate.linkId) order.push(`.spec/links/${candidate.linkId}.json`);
    validateItem(item);
  }
  assert.deepEqual(writes.slice(1).map((entry) => entry.path), order);
}));

test("audit record", () => withFixture(async (dir) => {
  const expected = await expectedReverse(dir);
  const before = await auditCount(dir);
  const { auditRecord } = await service(dir).reverse({});
  assert.equal(await auditCount(dir), before + 1);
  assert.equal(auditRecord.operation, "reverse.run");
  assert.deepEqual(auditRecord.actor, HUMAN);
  assert.equal(auditRecord.target, "*");
  assert.equal(auditRecord.summary, `reverse: ${expected.candidates} created, ${expected.skips} skipped`);
  assert.equal(auditRecord.details.created.length, expected.candidates);
  assert.equal(auditRecord.details.evidence.length, expected.evidence);
  assert.equal(auditRecord.details.links.length, expected.links);
}));

test("second run writes nothing", () => withFixture(async (dir) => {
  const expected = await expectedReverse(dir);
  const svc = service(dir);
  await svc.reverse({});
  const snapshot = await snapshotSpec(dir);
  const second = await svc.reverse({});
  assert.deepEqual(second.result.candidates, []);
  assert.deepEqual(second.writes, []);
  assert.equal(second.auditRecord, null);
  const reasons = second.result.skipped.map((entry) => entry.reason);
  assert.equal(reasons.filter((reason) => reason === "exists").length, expected.candidates);
  assert.equal(reasons.filter((reason) => reason === "covered").length, expected.skips);
  assert.equal(reasons.length, expected.candidates + expected.skips);
  assert.deepEqual(await snapshotSpec(dir), snapshot);
}));

test("rejected stays rejected", () => withFixture(async (dir) => {
  const svc = service(dir);
  const first = await svc.reverse({});
  const id = first.result.candidates.find((entry) => entry.key === REOPEN_FUNCTION).id;
  await svc.transition(id, { action: "reject", rationale: "Not a requirement" });
  const second = await svc.reverse({});
  const skip = second.result.skipped.find((entry) => entry.key === REOPEN_FUNCTION);
  assert.deepEqual({ reason: skip.reason, by: skip.by }, { reason: "rejected-before", by: [id] });
}));

test("dry run", () => withFixture(async (dir) => {
  const expected = await expectedReverse(dir);
  const svc = service(dir);
  const snapshot = await snapshotSpec(dir);
  const dry = await svc.reverse({}, { dryRun: true });
  assert.equal(dry.result.candidates.length, expected.candidates);
  assert.equal(dry.writes.length, expected.writes);
  assert.ok(dry.result.candidates.every((candidate) => typeof candidate.id === "string"));
  assert.equal(dry.auditRecord, null);
  assert.deepEqual(await snapshotSpec(dir), snapshot);
  const real = await svc.reverse({});
  assert.deepEqual(real.result.candidates.map((entry) => entry.id), dry.result.candidates.map((entry) => entry.id));
}));

test("limit by path and kind", () => withFixture(async (dir) => {
  const { result } = await service(dir).reverse({ paths: ["src/routes.js"], kinds: ["route"] });
  assert.equal(result.candidates.length, 2);
  assert.ok(result.candidates.every((entry) => entry.type === "api"));
  assert.ok(result.skipped.every((entry) => entry.kind === "route"));
}));

test("path outside root", () => withFixture(async (dir) => {
  const snapshot = await snapshotSpec(dir);
  await assert.rejects(service(dir).reverse({ paths: ["../outside"] }), specError("PATH_OUTSIDE_ROOT"));
  assert.deepEqual(await snapshotSpec(dir), snapshot);
}));

test("missing path", () => withFixture(async (dir) => {
  await assert.rejects(service(dir).reverse({ paths: ["src/none.js"] }), specError("NOT_FOUND"));
}));

test("too many paths", () => withFixture(async (dir) => {
  const snapshot = await snapshotSpec(dir);
  const paths = Array.from({ length: 101 }, () => "src/routes.js");
  await assert.rejects(service(dir).reverse({ paths }), specError("VALIDATION_FAILED", (error) => {
    assert.equal(field(error).path, "paths");
  }));
  assert.deepEqual(await snapshotSpec(dir), snapshot);
}));

test("bad kinds", () => withFixture(async (dir) => {
  const svc = service(dir);
  const fails = (kinds, rule, path) => assert.rejects(svc.reverse({ kinds }), specError("VALIDATION_FAILED", (error) => {
    assert.deepEqual({ rule: field(error).rule, path: field(error).path }, { rule, path });
  }));
  await fails(["class"], "enum", "kinds[0]");
  await assert.rejects(svc.reverse({ kinds: ["class"] }), (error) => field(error).message.includes("guard"));
  await fails([], "min", "kinds");
  await fails(["route", "route"], "unique", "kinds[1]");
}));

test("agent needs propose", () => withFixture(async (dir) => {
  let scanned = false;
  const stub = { scan: async () => { scanned = true; throw new Error("scan should not run"); } };
  await writeAgents(dir, { "agent-a": ["read"] });
  await assert.rejects(service(dir, AGENT_A, { evidenceProvider: stub }).reverse({}), specError("PERMISSION_DENIED"));
  assert.equal(scanned, false);

  await writeAgents(dir, { "agent-a": ["read", "propose"] });
  const svc = service(dir, AGENT_A);
  const { result, auditRecord } = await svc.reverse({});
  assert.ok(result.candidates.length > 0);
  for (const candidate of result.candidates) assert.deepEqual((await svc.getItem(candidate.id)).item.createdBy, SYSTEM);
  assert.deepEqual(auditRecord.actor, AGENT_A);
}));

test("idempotent replay", () => withFixture(async (dir) => {
  const svc = service(dir);
  const before = await auditCount(dir);
  const first = await svc.reverse({}, { idempotencyKey: "reverse-1" });
  const second = await svc.reverse({}, { idempotencyKey: "reverse-1" });
  assert.deepEqual(second, first);
  assert.equal(await auditCount(dir), before + 1);
}));

test("parse failure continues", () => withFixture(async (dir) => {
  const content = await readFile(join(dir, "src", "routes.js"), "utf8");
  const stub = {
    scan: async () => ({
      scan: { files: [{ path: "src/routes.js", language: "javascript", bytes: Buffer.byteLength(content), content }] },
      codeGraph: null,
      symbols: [],
      routes: [{
        id: "src/routes.js#POST /members/:id/reopen", method: "POST", path: "/members/:id/reopen", file: "src/routes.js",
        line: 6, endLine: 6, handler: "reopenMembership", isTest: false, language: "javascript"
      }],
      tests: [],
      diagnostics: [{ severity: "error", code: "PARSE_ERROR", message: "Unexpected token", file: "src/bad.js" }]
    })
  };
  const { result } = await service(dir, HUMAN, { evidenceProvider: stub }).reverse({});
  assert.deepEqual(result.candidates.map((entry) => entry.key), [REOPEN_ROUTE]);
}));

test("evidence reused", () => withFixture(async (dir) => {
  const svc = service(dir);
  const added = await svc.addEvidence({ kind: "code", locator: { path: "src/routes.js", startLine: 6, endLine: 6 } });
  const evidenceId = added.result.item.id;
  const { result } = await svc.reverse({});
  const candidate = result.candidates.find((entry) => entry.key === REOPEN_ROUTE);
  assert.deepEqual((await svc.getItem(candidate.id)).item.evidence, [evidenceId]);
  assert.deepEqual(result.evidence.find((entry) => entry.id === evidenceId), { id: evidenceId, deduplicated: true });
}));

// ---------- amendment A1 (T018) ----------

const REQUEST_GUARD = "rule|src/membership.js#requestClosure if member.state !== \"ACTIVE\"";
const MEMBERSHIP = "src/membership.js";

async function editFile(dir, path, change) {
  const file = join(dir, path);
  await writeFile(file, change((await readFile(file, "utf8")).replace(/\r\n/g, "\n")));
}

async function rejectReopen(svc) {
  const first = await svc.reverse({});
  const id = first.result.candidates.find((entry) => entry.key === REOPEN_FUNCTION).id;
  await svc.transition(id, { action: "reject", rationale: "Not a requirement" });
  return id;
}

test("guard candidates", () => withFixture(async (dir) => {
  const svc = service(dir);
  const { result } = await svc.reverse({});
  const rules = result.candidates.filter((entry) => entry.type === "rule");
  assert.equal(rules.length, 4);

  const request = rules.find((entry) => entry.key === REQUEST_GUARD);
  const { item } = await svc.getItem(request.id);
  assert.equal(item.title, "Only active members can request closure");
  assert.equal(item.ruleKind, "validation");
  assert.equal(item.condition, "member.state !== \"ACTIVE\"");
  assert.equal(item.consequence, "requestClosure throws Error: Only active members can request closure");
  assert.equal(item.confidence, 0.3);
  assert.deepEqual((await svc.getItem(item.evidence[0])).item.locator,
    { path: MEMBERSHIP, startLine: 4, endLine: 4, symbol: "requestClosure" });
  const { link } = await svc.getLink(request.linkId);
  assert.deepEqual([link.from, link.to, link.type], [request.id, "code:src/membership.js#requestClosure", "implemented-in"]);

  const close = result.skipped.find((entry) => entry.key.startsWith("rule|src/membership.js#closeMembership "));
  assert.deepEqual([close.reason, close.by], ["covered", ["RULE-0001"]]);
  assert.equal(rules.filter((entry) => entry.key.startsWith("rule|src/transactions.js#createTransaction ")).length, 2);
}));

test("kinds guard only", () => withFixture(async (dir) => {
  const { result } = await service(dir).reverse({ kinds: ["guard"] });
  assert.deepEqual(result.candidates.map((entry) => entry.type), ["rule", "rule", "rule", "rule"]);
  assert.deepEqual(result.skipped.map((entry) => [entry.kind, entry.reason]), [["guard", "covered"]]);
}));

test("guard-only run does not hide functions", () => withFixture(async (dir) => {
  const svc = service(dir);
  await svc.reverse({ kinds: ["guard"] });
  const { result } = await svc.reverse({ kinds: ["function"] });
  assert.ok(result.candidates.some((entry) => entry.key === REOPEN_FUNCTION));
}));

test("guard secret never stored", () => withFixture(async (dir) => {
  await writeFile(join(dir, "src", "keys.js"),
    "export function check(k) {\n  if (k !== \"AKIAABCDEFGHIJKLMNOP\") throw new Error(\"bad key\");\n}\n");
  const svc = service(dir);
  const { result } = await svc.reverse({ kinds: ["guard"] });
  const candidate = result.candidates.find((entry) => entry.key.startsWith("rule|src/keys.js#check "));
  assert.ok((await svc.getItem(candidate.id)).item.condition.includes("[REDACTED]"));
  const stored = await readdir(join(dir, ".spec"), { recursive: true, withFileTypes: true });
  for (const entry of stored.filter((file) => file.isFile())) {
    const path = join(entry.parentPath ?? entry.path, entry.name);
    assert.ok(!(await readFile(path, "utf8")).includes("AKIA"), path);
  }
  assert.ok(!JSON.stringify(result).includes("AKIA"));
}));

test("rejected comes back after edit", () => withFixture(async (dir) => {
  const svc = service(dir);
  const id = await rejectReopen(svc);
  const rejectedFile = join(dir, ".spec", "items", "requirement", `${id}.json`);
  const before = await readFile(rejectedFile);
  await editFile(dir, MEMBERSHIP, (text) => text.replace("state: \"ACTIVE\", closedAt: null", "state: \"REOPENED\", closedAt: null"));

  const { result } = await svc.reverse({});
  const candidate = result.candidates.find((entry) => entry.key === REOPEN_FUNCTION);
  assert.ok(candidate, "a new requirement candidate");
  assert.notEqual(candidate.id, id);
  assert.deepEqual(candidate.rejectedBefore, [id]);
  assert.deepEqual(await readFile(rejectedFile), before);

  const again = await svc.reverse({});
  assert.equal(again.result.skipped.find((entry) => entry.key === REOPEN_FUNCTION).reason, "exists");
}));

test("rejection survives a move", () => withFixture(async (dir) => {
  const svc = service(dir);
  const id = await rejectReopen(svc);
  await editFile(dir, MEMBERSHIP, (text) => `\n\n${text}`);
  const { result } = await svc.reverse({});
  const skip = result.skipped.find((entry) => entry.key === REOPEN_FUNCTION);
  assert.deepEqual([skip.reason, skip.by], ["rejected-before", [id]]);
}));
