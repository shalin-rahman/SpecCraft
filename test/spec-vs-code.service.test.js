// Spec 014 T010-T011: service.sync and service.verify.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSpecService } from "../src/spec-service.js";
import { recordCacheStats } from "../src/spec-store.js";
import { stableStringify } from "../src/stable-json.js";
import { FIXED_CLOCK, HUMAN, auditCount, copyFixture, snapshotSpec } from "./helpers/spec-fixture.js";

const CACHE = [".spec", ".cache", "verification.json"];

async function withFixture(fn, options = {}) {
  const { dir, cleanup } = await copyFixture();
  try {
    return await fn(dir, createSpecService({ root: dir, actor: HUMAN, clock: FIXED_CLOCK, ...options }));
  } finally {
    await cleanup();
  }
}

async function rejectsCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}

const findingFiles = async (dir) => {
  try {
    return (await readdir(join(dir, ".spec", "items", "finding"))).sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
};

const cacheExists = (dir) => readFile(join(dir, ...CACHE), "utf8").then(() => true, () => false);

// ---------- T010 sync ----------

test("sync writes cache and one audit record", () => withFixture(async (dir, service) => {
  const before = await auditCount(dir);
  const { result, writes, auditRecord } = await service.sync({});
  assert.equal(await auditCount(dir), before + 1);
  assert.equal(auditRecord.operation, "sync");
  assert.equal(auditRecord.target, "*");
  assert.deepEqual(auditRecord.actor, HUMAN);
  assert.equal(auditRecord.summary, "sync: 0 covered, 1 partial, 1 missing, 2 contradiction, 0 stale, 0 unverifiable, 4 undocumented");
  assert.deepEqual(auditRecord.details.counts, result.summary);
  assert.equal(auditRecord.details.created.length, 8);
  assert.equal(result.generatedAt, "2026-11-27T10:00:00.000Z");
  assert.equal(await readFile(join(dir, ...CACHE), "utf8"), stableStringify(result));
  assert.deepEqual(writes.at(-1), { path: ".spec/.cache/verification.json", action: "update" });
}));

test("sync dryRun writes nothing and returns planned writes", () => withFixture(async (dir, service) => {
  const before = await snapshotSpec(dir);
  const { result, writes, auditRecord } = await service.sync({}, { dryRun: true });
  assert.equal(auditRecord, null);
  assert.equal(result.summary.partial, 1);
  assert.deepEqual(await snapshotSpec(dir), before);
  assert.equal(await cacheExists(dir), false);
  assert.deepEqual(writes.map((entry) => entry.path), [
    ".spec/project.json", ...Array.from({ length: 8 }, (_, index) => `.spec/items/finding/FIND-000${index + 1}.json`),
    ".spec/.cache/verification.json"
  ]);
  // Options may also come inside the input (product scope §6.6).
  assert.equal((await service.sync({ dryRun: true })).auditRecord, null);
  assert.deepEqual(await snapshotSpec(dir), before);
}));

test("same idempotencyKey returns the first result without a second audit record", () => withFixture(async (dir, service) => {
  const first = await service.sync({}, { idempotencyKey: "sync-1" });
  const count = await auditCount(dir);
  const second = await service.sync({}, { idempotencyKey: "sync-1" });
  assert.deepEqual(second, first);
  assert.equal(await auditCount(dir), count);
}));

test("sync records findings with stable fingerprints", () => withFixture(async (dir, service) => {
  await service.sync({});
  const files = await findingFiles(dir);
  assert.equal(files.length, 8);
  const again = await service.sync({});
  assert.deepEqual(again.auditRecord.details, { counts: again.result.summary, created: [], updated: [] });
  assert.deepEqual(await findingFiles(dir), files);

  // Rejecting LINK-0006 ends REQ-0003's contradiction: that finding resolves as fixed and a missing finding opens.
  await service.transitionLink("LINK-0006", { action: "reject", rationale: "The guard was fixed" });
  const third = await service.sync({});
  assert.equal(third.result.requirements.find((entry) => entry.id === "REQ-0003").class, "missing");
  assert.equal(third.auditRecord.details.created.length, 1);
  const { findings } = await service.listFindings({ state: "all", target: "REQ-0003" });
  const byCategory = Object.fromEntries(findings.map((finding) => [finding.category, finding]));
  assert.equal(byCategory.contradiction.state, "resolved");
  assert.equal(byCategory.contradiction.resolution, "fixed");
  assert.match(byCategory.contradiction.resolutionRationale, /^Not detected by sync run at /);
  assert.equal(byCategory.missing.state, "open");
}));

// Spec 021 FR-001/FR-002: one listing serves the comparison, the drafts and the findings writer, and the
// revision reuses its stats. Before, a sync read every record twice and every finding a third time.
test("sync reads each store record once", () => withFixture(async (dir, service) => {
  await service.sync({});
  const folders = [...(await readdir(join(dir, ".spec", "items"))).map((type) => join(dir, ".spec", "items", type)), join(dir, ".spec", "links")];
  let records = 0;
  for (const folder of folders) records += (await readdir(folder)).filter((name) => name.endsWith(".json")).length;
  const reads = () => { const { hits, misses } = recordCacheStats(); return hits + misses; };
  const before = reads();
  const again = await service.sync({});
  assert.deepEqual(again.auditRecord.details, { counts: again.result.summary, created: [], updated: [] });
  assert.equal(reads() - before, records);
}));

test("undocumented route findings target the route file", () => withFixture(async (dir, service) => {
  await service.sync({});
  const { findings } = await service.listFindings({ category: "undocumented", target: "code:src/routes.js" });
  assert.deepEqual(findings.map((finding) => finding.statement).sort(), [
    "Route POST /members/:id/reopen is not linked to any spec item.",
    "Route POST /members/:id/transactions is not linked to any spec item."
  ]);
}));

test("sync works without a findings writer and adds a diagnostic", () => withFixture(async (dir, service) => {
  const { result, auditRecord } = await service.sync({});
  assert.deepEqual(result.diagnostics.map((entry) => entry.code), ["findings-writer-missing"]);
  assert.deepEqual(await findingFiles(dir), []);
  assert.deepEqual(auditRecord.details.created, []);
}, { findingsWriter: null }));

test("sync without a store returns STORE_NOT_INITIALIZED", async () => {
  const root = await mkdtemp(join(tmpdir(), "speccraft-empty-"));
  try {
    await rejectsCode(createSpecService({ root, actor: HUMAN, clock: FIXED_CLOCK }).sync({}), "STORE_NOT_INITIALIZED");
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("sync path outside root returns PATH_OUTSIDE_ROOT", () => withFixture(async (dir, service) => {
  const before = await snapshotSpec(dir);
  await rejectsCode(service.sync({ paths: ["../x"] }), "PATH_OUTSIDE_ROOT");
  assert.deepEqual(await snapshotSpec(dir), before);
  assert.equal(await cacheExists(dir), false);
}));

test("sync missing path returns NOT_FOUND", () => withFixture(async (dir, service) => {
  await rejectsCode(service.sync({ paths: ["src/none.js"] }), "NOT_FOUND");
  await rejectsCode(service.sync({ full: "yes" }), "VALIDATION_FAILED");
  assert.equal((await service.sync({ paths: ["src/membership.js"], full: true })).result.summary.partial, 1);
}));

// ---------- T011 verify ----------

test("verify on fixture fails at high", () => withFixture(async (dir, service) => {
  const { report, failOn, failed, worst } = await service.verify({ failOn: "high" });
  assert.deepEqual([failOn, failed, worst], ["high", true, "high"]);
  assert.equal(report.summary.missing, 1);
  assert.equal((await service.verify()).failed, true, "high is the default");
}));

test("verify passes with failOn none", () => withFixture(async (dir, service) => {
  assert.equal((await service.verify({ failOn: "none" })).failed, false);
  assert.equal((await service.verify({ failOn: "critical" })).failed, false);
}));

test("verify rejects unknown failOn with VALIDATION_FAILED", () => withFixture(async (dir, service) => {
  await rejectsCode(service.verify({ failOn: "info" }), "VALIDATION_FAILED");
  await rejectsCode(service.verify({ failOn: "severe" }), "VALIDATION_FAILED");
}));

test("verify appends no audit record and no findings", () => withFixture(async (dir, service) => {
  const before = await snapshotSpec(dir);
  const { report } = await service.verify({});
  assert.deepEqual(await snapshotSpec(dir), before);
  assert.deepEqual(await findingFiles(dir), []);
  assert.equal(await readFile(join(dir, ...CACHE), "utf8"), stableStringify(report));
}));

test("verify returns report when cache write fails", () => withFixture(async (dir, service) => {
  // A directory where the cache file should be makes the write fail.
  await mkdir(join(dir, ...CACHE), { recursive: true });
  const { report, failed } = await service.verify({});
  assert.equal(failed, true);
  assert.deepEqual(report.diagnostics.map((entry) => entry.code), ["cache-write-failed"]);
}));

test("verify without a store returns STORE_NOT_INITIALIZED", async () => {
  const root = await mkdtemp(join(tmpdir(), "speccraft-empty-"));
  try {
    await rejectsCode(createSpecService({ root, actor: HUMAN, clock: FIXED_CLOCK }).verify({}), "STORE_NOT_INITIALIZED");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
