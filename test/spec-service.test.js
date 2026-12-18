import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareIds } from "../src/spec-schema.js";
import { createSpecService } from "../src/spec-service.js";
import { createSpecStore, recordCacheStats } from "../src/spec-store.js";
import { stableStringify } from "../src/stable-json.js";
import {
  AGENT_A, AGENT_B, FIXED_CLOCK, FIXED_TIME, HUMAN, auditCount, copyFixture, snapshotSpec, writeAgents
} from "./helpers/spec-fixture.js";

const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

async function setup() {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  const as = (actor) => createSpecService({ root: dir, clock: FIXED_CLOCK, actor });
  return { dir, as, human: as(HUMAN), agentA: as(AGENT_A), agentB: as(AGENT_B) };
}

const rejectsWith = (promise, code, check) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code, error.message);
  check?.(error);
  return true;
});

const field = (error) => error.details.fields?.[0] ?? {};
const sha = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

const requirement = (extra = {}) => ({
  type: "requirement", title: "Officer list", statement: "Only branch managers count as authorized officers.",
  kind: "functional", priority: "low", ...extra
});

describe("core", () => {
  test("bad actor", () => {
    assert.throws(() => createSpecService({ root: tmpdir(), actor: { id: "", kind: "human" } }), (error) => {
      assert.equal(error.code, "VALIDATION_FAILED");
      assert.equal(field(error).path, "actor");
      return true;
    });
  });

  test("getProject counts", async () => {
    const { human } = await setup();
    const { counts, links, changesets, agents } = await human.getProject();
    assert.equal(counts.byType.requirement, 4);
    assert.equal(counts.byStatus.approved, 13);
    assert.equal(links.total, 7);
    assert.deepEqual(changesets, { open: 0, conflicted: 0 });
    assert.deepEqual(agents, { actors: [], defaultAgentPermissions: ["read", "propose"] });
  });

  test("getItem with links", async () => {
    const { human } = await setup();
    const { item, links } = await human.getItem("REQ-0001");
    assert.equal(item.id, "REQ-0001");
    assert.equal(links.outgoing.length, 5);
    assert.equal(links.incoming.length, 1);
  });

  test("getLink reads one link", async () => {
    const { human } = await setup();
    const { link } = await human.getLink("LINK-0001");
    assert.equal(link.to, "RULE-0001");
    await rejectsWith(human.getLink("LINK-0102"), "NOT_FOUND");
    await rejectsWith(human.getLink("REQ-0001"), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "id"));
  });

  test("getItem bad id", async () => {
    const { human } = await setup();
    await rejectsWith(human.getItem("../x"), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "id"));
  });

  test("listItems empty page", async () => {
    const { human } = await setup();
    assert.deepEqual(await human.listItems({ type: "decision" }), { items: [], nextCursor: null });
  });

  test("listItems pages with a cursor", async () => {
    const { human } = await setup();
    const first = await human.listItems({ type: "requirement", limit: 2 });
    assert.deepEqual(first.items.map((item) => item.id), ["REQ-0001", "REQ-0002"]);
    assert.equal(first.nextCursor, "REQ-0002");
    const second = await human.listItems({ type: "requirement", limit: 2, cursor: first.nextCursor });
    assert.deepEqual(second.items.map((item) => item.id), ["REQ-0003", "REQ-0004"]);
    assert.equal(second.nextCursor, null);
  });

  // Read methods scan the store with frozen shared records (spec-store listItems { shared: true }); what they
  // return must still be the caller's own, writable data.
  test("read results are writable copies of shared records", async () => {
    const { human } = await setup();
    const frozenPath = (value, path = "") => {
      if (value === null || typeof value !== "object") return null;
      if (Object.isFrozen(value)) return path || "/";
      for (const [key, child] of Object.entries(value)) {
        const found = frozenPath(child, `${path}/${key}`);
        if (found) return found;
      }
      return null;
    };
    const results = {
      list: await human.listItems({ limit: 5 }),
      item: await human.getItem("REQ-0001"),
      trace: await human.trace("REQ-0001"),
      impact: await human.impact({ id: "REQ-0001" }),
      context: await human.buildContext({ target: "REQ-0001", budget: 4000 })
    };
    for (const [name, result] of Object.entries(results)) assert.equal(frozenPath(result), null, name);
    results.list.items[0].title = "changed by the caller";
    results.item.links.outgoing[0].type = "changed";
    assert.notEqual((await human.listItems({ limit: 5 })).items[0].title, "changed by the caller");
    assert.notEqual((await human.getItem("REQ-0001")).links.outgoing[0].type, "changed");
  });

  test("getItem type mismatch", async () => {
    const { human } = await setup();
    await rejectsWith(human.getItem("REQ-0001", { type: "rule" }), "NOT_FOUND");
  });

  test("search ranks title first", async () => {
    const { human } = await setup();
    const { results } = await human.search({ q: "closure" });
    const ids = results.map((result) => result.id);
    assert.equal(ids[0], "REQ-0002");
    assert.equal(results[0].score, 3);
    const statementOnly = results.find((result) => result.id === "REQ-0001");
    assert.equal(statementOnly.score, 1);
    assert.ok(ids.indexOf("REQ-0002") < ids.indexOf("REQ-0001"));
    assert.ok(statementOnly.snippet.toLowerCase().includes("closure"));
  });

  test("search hides rejected", async () => {
    const { agentA, human } = await setup();
    await agentA.createItem(requirement({ title: "Zebra crossing rule" }));
    await human.transition("REQ-0005", { action: "reject", rationale: "Out of scope" });
    assert.deepEqual((await human.search({ q: "zebra" })).results, []);
    assert.equal((await human.search({ q: "zebra", status: "rejected" })).results[0].id, "REQ-0005");
  });

  test("search rejects empty q", async () => {
    const { human } = await setup();
    await rejectsWith(human.search({ q: "  " }), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "q"));
  });

  test("human create starts draft", async () => {
    const { human } = await setup();
    const { result, writes, auditRecord } = await human.createItem(requirement());
    assert.equal(result.item.id, "REQ-0005");
    assert.equal(result.item.status, "draft");
    assert.equal(result.item.source, "human");
    assert.equal(result.item.version, 1);
    assert.deepEqual(writes, [
      { path: ".spec/project.json", action: "update" },
      { path: ".spec/items/requirement/REQ-0005.json", action: "create" }
    ]);
    assert.equal(auditRecord.operation, "item.create");
  });

  test("agent create starts proposed", async () => {
    const { agentA } = await setup();
    const { result } = await agentA.createItem(requirement());
    assert.equal(result.item.status, "proposed");
    assert.equal(result.item.source, "inferred");
    assert.equal(result.item.confidence, 0.5);
  });

  test("agent confidence capped", async () => {
    const { agentA } = await setup();
    const imported = await agentA.createItem(requirement({ confidence: 0.95, source: "imported" }));
    assert.equal(imported.result.item.confidence, 0.8);
    const inferred = await agentA.createItem(requirement({ title: "Other", confidence: 0.95, source: "inferred" }));
    assert.equal(inferred.result.item.confidence, 0.6);
  });

  test("agent cannot claim human source", async () => {
    const { agentA } = await setup();
    await rejectsWith(agentA.createItem(requirement({ source: "human" })), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).path, "source"));
  });

  test("read-only input field", async () => {
    const { human } = await setup();
    await rejectsWith(human.createItem(requirement({ status: "approved" })), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).rule, "consistency"));
  });

  test("unknown evidence", async () => {
    const { human } = await setup();
    await rejectsWith(human.createItem(requirement({ evidence: ["EVD-0099"] })), "NOT_FOUND",
      (error) => assert.equal(error.details.id, "EVD-0099"));
  });

  test("duplicate API", async () => {
    const { human } = await setup();
    await rejectsWith(human.createItem({ type: "api", title: "Close again", statement: "Duplicate.", method: "POST", path: "/members/{id}/close" }),
      "VALIDATION_FAILED", (error) => {
        assert.equal(field(error).rule, "unique");
        assert.equal(error.details.existing, "API-0001");
      });
  });

  test("dry run writes nothing", async () => {
    const { dir, human } = await setup();
    const before = await snapshotSpec(dir);
    const dry = await human.createItem(requirement(), { dryRun: true });
    assert.equal(dry.result.item.id, "REQ-0005");
    assert.equal(dry.auditRecord, null);
    assert.equal(dry.writes.length, 2);
    assert.deepEqual(await snapshotSpec(dir), before);
    const real = await human.createItem(requirement());
    assert.equal(real.result.item.id, "REQ-0005");
  });

  test("agent without read", async () => {
    const { dir, agentA } = await setup();
    await writeAgents(dir, { "agent-a": [] });
    await rejectsWith(agentA.getProject(), "PERMISSION_DENIED");
  });

  test("invalid agents file blocks agents, not humans", async () => {
    const { dir, agentA, human } = await setup();
    await writeFile(join(dir, ".spec", "agents.json"), "{");
    await rejectsWith(agentA.getItem("REQ-0001"), "STORE_CORRUPT");
    assert.equal((await human.getItem("REQ-0001")).item.id, "REQ-0001");
  });

  test("one audit record per mutation", async () => {
    const { dir, human } = await setup();
    for (const title of ["One", "Two", "Three"]) await human.createItem(requirement({ title }));
    assert.equal(await auditCount(dir), 3);
    assert.equal((await human.readAudit()).verified, true);
  });

  test("uninitialized store", async () => {
    const root = await mkdtemp(join(tmpdir(), "speccraft-empty-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const human = createSpecService({ root, clock: FIXED_CLOCK, actor: HUMAN });
    await rejectsWith(human.createItem(requirement()), "STORE_NOT_INITIALIZED");
    const { result } = await human.init({ name: "demo" });
    assert.equal(result.created, true);
    const again = await human.init({ name: "demo" });
    assert.equal(again.result.created, false);
    assert.deepEqual(again.writes, []);
    await rejectsWith(createSpecService({ root, actor: AGENT_A }).init(), "PERMISSION_DENIED");
  });
});

describe("idempotency", () => {
  test("same key same payload", async () => {
    const { dir, human } = await setup();
    const first = await human.createItem(requirement(), { idempotencyKey: "k1" });
    const second = await human.createItem(requirement(), { idempotencyKey: "k1" });
    assert.deepEqual(second, first);
    assert.equal(await auditCount(dir), 1);
    assert.equal((await human.listItems({ type: "requirement" })).items.length, 5);
  });

  test("same key different payload", async () => {
    const { human } = await setup();
    await human.createItem(requirement(), { idempotencyKey: "k1" });
    await rejectsWith(human.createItem(requirement({ title: "Changed" }), { idempotencyKey: "k1" }), "IDEMPOTENCY_MISMATCH",
      (error) => assert.equal(error.details.idempotencyKey, "k1"));
  });

  test("keys are per actor", async () => {
    const { agentA, agentB } = await setup();
    const a = await agentA.createItem(requirement(), { idempotencyKey: "k1" });
    const b = await agentB.createItem(requirement(), { idempotencyKey: "k1" });
    assert.notEqual(a.result.item.id, b.result.item.id);
  });

  test("dry run not stored", async () => {
    const { human } = await setup();
    await human.createItem(requirement(), { dryRun: true, idempotencyKey: "k2" });
    const { result } = await human.createItem(requirement({ title: "Different" }), { idempotencyKey: "k2" });
    assert.equal(result.item.title, "Different");
  });

  test("bad key", async () => {
    const { human } = await setup();
    await rejectsWith(human.createItem(requirement(), { idempotencyKey: "a b" }), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).path, "options.idempotencyKey"));
  });

  test("cache cap", async () => {
    const { dir, human } = await setup();
    const entries = Array.from({ length: 1000 }, (_, index) => ({
      actorId: HUMAN.id, key: `old-${index}`, payloadHash: sha(String(index)), response: {}, at: FIXED_TIME
    }));
    await human.init();
    await writeFile(join(dir, ".spec", ".cache", "idempotency.json"), stableStringify({ entries }));
    await human.createItem(requirement(), { idempotencyKey: "new" });
    const stored = JSON.parse(await readFile(join(dir, ".spec", ".cache", "idempotency.json"), "utf8"));
    assert.equal(stored.entries.length, 1000);
    assert.equal(stored.entries[0].key, "old-1");
    assert.equal(stored.entries.at(-1).key, "new");
  });

  test("deleted cache is safe", async () => {
    const { dir, human } = await setup();
    await human.createItem(requirement(), { idempotencyKey: "k1" });
    await unlink(join(dir, ".spec", ".cache", "idempotency.json"));
    const { result } = await human.createItem(requirement({ title: "Next" }), { idempotencyKey: "k3" });
    assert.equal(result.item.id, "REQ-0006");
  });
});

describe("links", () => {
  const input = { from: "REQ-0002", to: "RULE-0001", type: "governed-by", evidence: ["EVD-0001"], rationale: "Same rule" };

  test("human link with evidence is approved", async () => {
    const { human } = await setup();
    const { result, auditRecord } = await human.createLink(input);
    assert.equal(result.link.id, "LINK-0008");
    assert.equal(result.link.status, "approved");
    assert.equal(auditRecord.operation, "link.create");
  });

  test("human link without evidence is proposed", async () => {
    const { human } = await setup();
    const { result } = await human.createLink({ ...input, evidence: [] });
    assert.equal(result.link.status, "proposed");
  });

  test("agent link is proposed", async () => {
    const { agentA } = await setup();
    const { result } = await agentA.createLink(input);
    assert.equal(result.link.status, "proposed");
    assert.equal(result.link.source, "inferred");
  });

  test("duplicate link", async () => {
    const { human } = await setup();
    await rejectsWith(human.createLink({ from: "REQ-0001", to: "RULE-0001", type: "governed-by" }), "VALIDATION_FAILED", (error) => {
      assert.equal(field(error).rule, "unique");
      assert.equal(error.details.existing, "LINK-0001");
    });
  });

  test("missing endpoint", async () => {
    const { human } = await setup();
    await rejectsWith(human.createLink({ ...input, to: "RULE-0099" }), "NOT_FOUND");
  });

  test("code ref not checked", async () => {
    const { human } = await setup();
    const { result } = await human.createLink({ from: "REQ-0002", to: "code:src/nowhere.js#x", type: "implemented-in" });
    assert.equal(result.link.to, "code:src/nowhere.js#x");
  });

  test("agent removes own proposed link only", async () => {
    const { dir, agentA } = await setup();
    await rejectsWith(agentA.removeLink("LINK-0001"), "PERMISSION_DENIED");
    await agentA.createLink(input);
    const { writes, auditRecord } = await agentA.removeLink("LINK-0008");
    assert.deepEqual(writes, [{ path: ".spec/links/LINK-0008.json", action: "delete" }]);
    assert.equal(auditRecord.operation, "link.remove");
    await rejectsWith(readFile(join(dir, ".spec", "links", "LINK-0008.json")), "ENOENT");
  });

  test("approve link", async () => {
    const { agentA, human } = await setup();
    await agentA.createLink(input);
    await rejectsWith(agentA.transitionLink("LINK-0008", { action: "approve", rationale: "ok" }), "HUMAN_APPROVAL_REQUIRED");
    const { result, auditRecord } = await human.transitionLink("LINK-0008", { action: "approve", rationale: "Checked", evidence: ["EVD-0001"] });
    assert.equal(result.link.status, "approved");
    assert.equal(result.link.version, 2);
    assert.equal(auditRecord.operation, "link.transition");
  });
});

describe("clarifications", () => {
  const ask = { target: "REQ-0001", question: "Which officers count as authorized?" };

  test("agent asks", async () => {
    const { agentA } = await setup();
    const { result } = await agentA.createClarification(ask);
    assert.equal(result.item.id, "CLAR-0001");
    assert.equal(result.item.state, "open");
    assert.equal(result.item.status, "proposed");
    assert.equal(result.item.title, ask.question);
  });

  test("long question title", async () => {
    const { agentA } = await setup();
    const question = `${"word ".repeat(24)}end`;
    assert.ok(question.length >= 120);
    const { result } = await agentA.createClarification({ target: "REQ-0001", question });
    assert.ok(result.item.title.length <= 80);
    assert.ok(question.startsWith(`${result.item.title} `));
  });

  test("missing target", async () => {
    const { agentA } = await setup();
    await rejectsWith(agentA.createClarification({ ...ask, target: "REQ-0099" }), "NOT_FOUND");
  });

  test("human answers", async () => {
    const { agentA, human } = await setup();
    await agentA.createClarification(ask);
    const { result, auditRecord } = await human.answerClarification("CLAR-0001", { answer: "Branch managers" });
    assert.equal(result.item.state, "answered");
    assert.deepEqual(result.item.answeredBy, HUMAN);
    assert.equal(result.item.answeredAt, FIXED_TIME);
    assert.equal(auditRecord.operation, "clarification.answer");
  });

  test("agent cannot answer", async () => {
    const { agentA, agentB } = await setup();
    await agentA.createClarification(ask);
    await rejectsWith(agentB.answerClarification("CLAR-0001", { answer: "x" }), "PERMISSION_DENIED");
  });

  test("answer twice", async () => {
    const { agentA, human } = await setup();
    await agentA.createClarification(ask);
    await human.answerClarification("CLAR-0001", { answer: "Branch managers" });
    await rejectsWith(human.answerClarification("CLAR-0001", { answer: "Again" }), "INVALID_TRANSITION");
  });

  test("withdraw", async () => {
    const { agentA } = await setup();
    await agentA.createClarification(ask);
    await rejectsWith(agentA.updateItem("CLAR-0001", { state: "answered" }), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).rule, "consistency"));
    const { result } = await agentA.updateItem("CLAR-0001", { state: "withdrawn" });
    assert.equal(result.item.state, "withdrawn");
  });
});

describe("evidence", () => {
  const transactionsLine = 'const ALLOWED_STATES = ["ACTIVE", "CLOSURE_REQUESTED", "CLOSED"];';
  const code = (path, startLine, endLine = startLine) => ({ kind: "code", locator: { path, startLine, endLine } });

  test("code evidence", async () => {
    const { human } = await setup();
    const { result, auditRecord } = await human.addEvidence(code("src/transactions.js", 1));
    assert.equal(result.item.id, "EVD-0007");
    assert.equal(result.item.status, "approved");
    assert.equal(result.item.contentHash, sha(transactionsLine));
    assert.equal(result.item.excerpt, transactionsLine);
    assert.equal(result.deduplicated, false);
    assert.equal(auditRecord.operation, "evidence.add");
  });

  test("CRLF same hash", async () => {
    const { dir, human } = await setup();
    await human.addEvidence(code("src/transactions.js", 1));
    const file = join(dir, "src", "transactions.js");
    await writeFile(file, (await readFile(file, "utf8")).replace(/\n/g, "\r\n"));
    const again = await human.addEvidence(code("src/transactions.js", 1));
    assert.equal(again.result.item.id, "EVD-0007");
    assert.equal(again.result.deduplicated, true);
    assert.deepEqual(again.writes, []);
  });

  test("dedup existing", async () => {
    const { human } = await setup();
    const { result, writes, auditRecord } = await human.addEvidence(code("src/membership.js", 8, 11));
    assert.equal(result.item.id, "EVD-0003");
    assert.equal(result.deduplicated, true);
    assert.deepEqual(writes, []);
    assert.equal(auditRecord, null);
  });

  test("agent evidence proposed", async () => {
    const { agentA } = await setup();
    const { result } = await agentA.addEvidence(code("src/routes.js", 6));
    assert.equal(result.item.status, "proposed");
  });

  test("secret redacted", async () => {
    const { dir, human } = await setup();
    const line = 'const k = "AKIAABCDEFGHIJKLMNOP";';
    await writeFile(join(dir, "src", "config.js"), `${line}\n`);
    const { result } = await human.addEvidence(code("src/config.js", 1));
    assert.ok(result.item.excerpt.includes("[REDACTED]"));
    assert.ok(!result.item.excerpt.includes("AKIA"));
    assert.equal(result.item.contentHash, sha(line));
  });

  test("excerpt cap", async () => {
    const { dir, human } = await setup();
    await writeFile(join(dir, "src", "long.js"), `${Array.from({ length: 30 }, () => "x".repeat(40)).join("\n")}\n`);
    const { result } = await human.addEvidence(code("src/long.js", 1, 30));
    assert.equal(result.item.excerpt.length, 500);
  });

  test("outside root", async () => {
    const { human } = await setup();
    await rejectsWith(human.addEvidence(code("../outside.js", 1)), "PATH_OUTSIDE_ROOT");
  });

  test("missing file", async () => {
    const { human } = await setup();
    await rejectsWith(human.addEvidence(code("src/missing.js", 1)), "NOT_FOUND");
  });

  test("bad range", async () => {
    const { human } = await setup();
    await rejectsWith(human.addEvidence(code("src/transactions.js", 1, 99)), "VALIDATION_FAILED", (error) => {
      assert.equal(field(error).rule, "max");
      assert.equal(field(error).path, "endLine");
    });
    await rejectsWith(human.addEvidence(code("src/transactions.js", 0, 1)), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).rule, "min"));
  });

  test("too large", async () => {
    const { dir, human } = await setup();
    const projectFile = join(dir, ".spec", "project.json");
    const project = JSON.parse(await readFile(projectFile, "utf8"));
    project.settings.scan.maxFileBytes = 1024;
    await writeFile(projectFile, stableStringify(project));
    await writeFile(join(dir, "src", "big.js"), `${"// filler line\n".repeat(100)}`);
    await rejectsWith(human.addEvidence(code("src/big.js", 1)), "PAYLOAD_TOO_LARGE");
  });

  test("llm evidence", async () => {
    const { human } = await setup();
    const { result, auditRecord } = await human.addEvidence({ kind: "llm", excerpt: "Model says X", model: "m" });
    assert.equal(result.item.status, "proposed");
    assert.equal(result.item.source, "inferred");
    assert.ok(result.item.confidence <= 0.6);
    assert.equal(auditRecord.details.model, "m");
  });

  test("human-note is human only", async () => {
    const { agentA, human } = await setup();
    await rejectsWith(agentA.addEvidence({ kind: "human-note", excerpt: "x" }), "PERMISSION_DENIED");
    const { result } = await human.addEvidence({ kind: "human-note", excerpt: "Confirmed with the branch office." });
    assert.equal(result.item.status, "approved");
  });

  test("url must be http", async () => {
    const { human } = await setup();
    await rejectsWith(human.addEvidence({ kind: "human-note", excerpt: "See file", locator: { url: "file:///etc/passwd" } }),
      "VALIDATION_FAILED");
  });

  test("attach to an item", async () => {
    const { agentA } = await setup();
    await agentA.createItem(requirement());
    const { result, writes } = await agentA.addEvidence({ ...code("src/membership.js", 8, 11), attachTo: "REQ-0005" });
    assert.equal(result.item.id, "EVD-0003");
    assert.deepEqual(writes, [{ path: ".spec/items/requirement/REQ-0005.json", action: "update" }]);
    assert.ok((await agentA.getItem("REQ-0005")).item.evidence.includes("EVD-0003"));
    await rejectsWith(agentA.addEvidence({ ...code("src/membership.js", 1), attachTo: "REQ-0001" }), "INVALID_TRANSITION");
  });
});

describe("doctor", () => {
  const check = (report, name) => report.checks.find((entry) => entry.name === name);

  test("tokens check warns about expired, expiring and unexpiring tokens without failing", async () => {
    const { dir, human } = await setup();
    const at = (days) => new Date(Date.parse(FIXED_TIME) + days * 24 * 60 * 60 * 1000).toISOString();
    const hash = (n) => `sha256:${String(n).repeat(64)}`;
    const write = (actors) => writeFile(join(dir, ".spec", "agents.json"), JSON.stringify({ actors: actors.map((entry) => ({ kind: entry.id.split(":")[0], createdAt: FIXED_TIME, ...entry })) }));
    await write([
      { id: "human:old", tokenHash: hash(1), tokenExpiresAt: at(-1) },
      { id: "human:soon", tokenHash: hash(2), tokenExpiresAt: at(10) },
      { id: "agent:legacy", tokenHash: hash(3) },
      { id: "agent:fine", tokenHash: hash(4), tokenExpiresAt: at(60) },
      { id: "agent:none" }
    ]);
    let report = await human.doctor();
    const tokensCheck = report.checks.find((entry) => entry.name === "tokens");
    assert.equal(tokensCheck.level, "warning");
    assert.deepEqual(tokensCheck.details, { expired: ["human:old"], expiringSoon: ["human:soon"], noExpiry: ["agent:legacy"] });
    assert.equal(report.ok, true);
    const { doctorExitCode } = await import("../src/cli.js");
    assert.equal(doctorExitCode(report), 0);
    await write([{ id: "agent:fine", tokenHash: hash(4), tokenExpiresAt: at(60) }]);
    report = await human.doctor();
    assert.deepEqual(report.checks.find((entry) => entry.name === "tokens"), { name: "tokens", ok: true, message: "ok", details: {} });
  });

  test("clean fixture", async () => {
    const { human } = await setup();
    const report = await human.doctor();
    assert.equal(report.checks.length, 9);
    assert.deepEqual(report.checks.filter((entry) => !entry.ok), []);
    assert.equal(report.ok, true);
  });

  test("not initialized", async () => {
    const root = await mkdtemp(join(tmpdir(), "speccraft-empty-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const report = await createSpecService({ root, actor: HUMAN }).doctor();
    assert.equal(check(report, "store-initialized").ok, false);
    assert.equal(check(report, "node-version").ok, true);
    assert.ok(report.checks.filter((entry) => !["node-version", "store-initialized"].includes(entry.name))
      .every((entry) => !entry.ok && entry.message.startsWith("skipped")));
  });

  test("broken chain", async () => {
    const { dir, human } = await setup();
    await human.createItem(requirement());
    await human.createItem(requirement({ title: "Second" }));
    const auditFile = join(dir, ".spec", "audit.jsonl");
    const lines = (await readFile(auditFile, "utf8")).split("\n");
    const first = JSON.parse(lines[0]);
    first.summary = "tampered";
    lines[0] = JSON.stringify(first);
    await writeFile(auditFile, lines.join("\n"));
    const result = check(await human.doctor(), "audit-chain");
    assert.equal(result.ok, false);
    assert.equal(result.details.brokenAt, 1);
  });

  test("dangling reference", async () => {
    const { dir, human } = await setup();
    await unlink(join(dir, ".spec", "items", "evidence", "EVD-0003.json"));
    const result = check(await human.doctor(), "references");
    assert.equal(result.ok, false);
    assert.deepEqual(result.details.missing, [{ from: "LINK-0004", ref: "EVD-0003" }]);
  });

  test("low counter", async () => {
    const { dir, human } = await setup();
    const projectFile = join(dir, ".spec", "project.json");
    const project = JSON.parse(await readFile(projectFile, "utf8"));
    project.counters.REQ = 1;
    await writeFile(projectFile, stableStringify(project));
    const result = check(await human.doctor(), "counters");
    assert.equal(result.ok, false);
    assert.deepEqual(result.details.counters, [{ prefix: "REQ", counter: 1, maxInUse: 4 }]);
  });

  test("stale lock", async () => {
    const { dir, human } = await setup();
    const lockFile = join(dir, ".spec", ".lock");
    await writeFile(lockFile, "{}");
    const old = new Date(Date.now() - 11 * 60 * 1000);
    await utimes(lockFile, old, old);
    const result = check(await human.doctor(), "lock");
    assert.equal(result.ok, false);
    assert.ok(result.details.ageMs > 10 * 60 * 1000);
  });

  test("partial apply", async () => {
    const { dir, human } = await setup();
    const owner = { id: "fixture-owner", kind: "human" };
    await mkdir(join(dir, ".spec", "changesets"), { recursive: true });
    await writeFile(join(dir, ".spec", "changesets", "CS-0001.json"), stableStringify({
      id: "CS-0001", title: "Partial", rationale: "Test", status: "open",
      operations: [{ op: "update", target: "REQ-0001", baseVersion: 2, patch: { title: "New" } }],
      reviews: [], appliedAt: null, appliedBy: null, conflicts: [],
      version: 1, createdAt: FIXED_TIME, createdBy: owner, updatedAt: FIXED_TIME, updatedBy: owner
    }));
    const projectFile = join(dir, ".spec", "project.json");
    const project = JSON.parse(await readFile(projectFile, "utf8"));
    project.counters.CS = 1;
    await writeFile(projectFile, stableStringify(project));
    const itemFile = join(dir, ".spec", "items", "requirement", "REQ-0001.json");
    const item = JSON.parse(await readFile(itemFile, "utf8"));
    item.history.push({ action: "changeset-apply", actor: owner, at: FIXED_TIME, version: 3, changeset: "CS-0001" });
    await writeFile(itemFile, stableStringify(item));
    const report = await human.doctor();
    assert.deepEqual(check(report, "changesets").details.ids, ["CS-0001"]);
    assert.equal(check(report, "changesets").ok, false);
  });

  test("corrupt file reported, not thrown", async () => {
    const { dir, human } = await setup();
    await writeFile(join(dir, ".spec", "items", "requirement", "REQ-0002.json"), "{");
    const result = check(await human.doctor(), "files-valid");
    assert.equal(result.ok, false);
    assert.equal(result.details.errors[0].path, ".spec/items/requirement/REQ-0002.json");
  });
});

describe("later methods", () => {
  test("later specs replaced every stub", async () => {
    const { human } = await setup();
    // Spec 017 replaced the Spec Kit and agent file stubs; an unknown field is an input error.
    await rejectsWith(human.exportSpeckit({ target: "speckit" }), "VALIDATION_FAILED");
    // Specs 015 and 016 replaced the buildContext, impact and trace stubs; an empty call is now an input error.
    await rejectsWith(human.buildContext({}), "VALIDATION_FAILED");
    await rejectsWith(human.impact(), "VALIDATION_FAILED");
  });
});

describe("finding guard (spec 012 T012)", () => {
  test("createItem refuses finding", async () => {
    const { human } = await setup();
    await rejectsWith(human.createItem({ type: "finding", title: "x", statement: "x" }), "VALIDATION_FAILED", (error) => {
      assert.equal(field(error).path, "type");
      assert.match(field(error).message, /findings are created by review and sync/);
    });
  });

  test("updateItem refuses FIND", async () => {
    const { human } = await setup();
    await rejectsWith(human.updateItem("FIND-0001", { title: "x" }), "VALIDATION_FAILED", (error) => assert.equal(field(error).path, "id"));
  });

  test("updateItem checks an optional expectedVersion", async () => {
    const { human, dir } = await setup();
    const { result } = await human.createItem(requirement());
    const id = result.item.id;
    const before = await snapshotSpec(dir);
    await rejectsWith(human.updateItem(id, { title: "Officer list v2" }, { expectedVersion: 2 }), "VERSION_CONFLICT", (error) => {
      assert.deepEqual(error.details, { target: id, baseVersion: 2, currentVersion: 1 });
    });
    assert.deepEqual(await snapshotSpec(dir), before);
    await rejectsWith(human.updateItem(id, { title: "x" }, { expectedVersion: 0 }), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).path, "options.expectedVersion"));
    const updated = await human.updateItem(id, { title: "Officer list v2" }, { expectedVersion: 1 });
    assert.equal(updated.result.item.version, 2);
    // Omitted: no caller check, as before spec 011.
    assert.equal((await human.updateItem(id, { title: "Officer list v3" })).result.item.version, 3);
  });

  test("transition refuses FIND", async () => {
    const { human } = await setup();
    await rejectsWith(human.transition("FIND-0001", { action: "approve", rationale: "x" }), "VALIDATION_FAILED",
      (error) => assert.equal(field(error).path, "id"));
  });
});

// specs/022-paged-item-listing: unfiltered lists page by file name and read only the page's records.
describe("name-based paging", () => {
  const ordered = async (dir) => {
    const records = await createSpecStore({ root: dir }).listItems();
    return records.sort((a, b) => compareIds(a.id, b.id));
  };

  test("listItemIds returns IDs without reading records", async () => {
    const { dir } = await setup();
    const store = createSpecStore({ root: dir });
    const before = recordCacheStats();
    const ids = await store.listItemIds();
    const after = recordCacheStats();
    assert.equal(after.hits + after.misses, before.hits + before.misses);
    assert.deepEqual([...ids].sort(compareIds), (await ordered(dir)).map((item) => item.id));
    assert.deepEqual(await store.listItemIds({ type: "decision" }), []);
    await rejectsWith(store.listItemIds({ type: "mystery" }), "VALIDATION_FAILED");
  });

  test("listItemIds rejects a bad file name and a wrong type folder", async () => {
    const { dir } = await setup();
    const store = createSpecStore({ root: dir });
    const folder = join(dir, ".spec", "items", "requirement");
    await writeFile(join(folder, "not-an-id.json"), "{}");
    await rejectsWith(store.listItemIds(), "STORE_CORRUPT", (error) => assert.equal(error.details.reason, "invalid file name"));
    await rm(join(folder, "not-an-id.json"));
    await writeFile(join(folder, "RULE-0099.json"), "{}");
    await rejectsWith(store.listItemIds(), "STORE_CORRUPT", (error) => assert.equal(error.details.reason, "type folder mismatch"));
  });

  test("unfiltered pages equal filtered-path pages", async () => {
    const { dir, human } = await setup();
    const all = await ordered(dir);
    assert.ok(all.length > 3);
    for (const type of [undefined, "requirement"]) {
      const expected = all.filter((item) => !type || item.type === type);
      const seen = [];
      let cursor;
      do {
        const page = await human.listItems({ type, limit: 2, cursor });
        seen.push(...page.items);
        cursor = page.nextCursor;
        assert.equal(cursor, seen.length < expected.length ? seen.at(-1).id : null);
      } while (cursor);
      assert.deepEqual(seen, expected);
    }
  });

  test("unfiltered page reads only its records", async () => {
    const { human } = await setup();
    const before = recordCacheStats();
    const page = await human.listItems({ limit: 2 });
    const after = recordCacheStats();
    assert.equal(page.items.length, 2);
    assert.equal(after.hits + after.misses - before.hits - before.misses, 2);
  });

  test("corrupt record on the page fails, off the page does not", async () => {
    const { dir, human } = await setup();
    const last = (await ordered(dir)).at(-1);
    await writeFile(join(dir, ".spec", "items", last.type, `${last.id}.json`), "{ not json");
    assert.equal((await human.listItems({ limit: 1 })).items.length, 1);
    await rejectsWith(human.listItems({ limit: 500 }), "STORE_CORRUPT");
    // A content filter reads every record, as before.
    await rejectsWith(human.listItems({ status: "approved", limit: 1 }), "STORE_CORRUPT");
  });
});
