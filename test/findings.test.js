// Spec 012 T003 and T008: finding fingerprint and the repeat-run writer.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { FINDINGS_INDEX, findingFingerprint, normalizeMessage, recordFindings } from "../src/findings.js";
import { formatId, validateItem } from "../src/spec-schema.js";
import { createSpecService } from "../src/spec-service.js";
import { createSpecStore } from "../src/spec-store.js";
import { FIXED_CLOCK, FIXED_TIME, HUMAN, copyFixture } from "./helpers/spec-fixture.js";

const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

const draft = (extra = {}) => ({
  detector: "review.vague-term", category: "ambiguity", severity: "medium", targets: ["REQ-0001"],
  message: "Vague term 'fast' has no measurable limit.",
  suggestedFix: "Replace 'fast' with a measurable value (number and unit, a named role, or a listed set).",
  fingerprintKey: "fast", evidence: [], ...extra
});

const VAGUE_ONLY = { detectors: ["review.vague-term"], targets: null };

// Runs recordFindings and commits its files and index, as the service mutation does.
async function setup() {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  const store = createSpecStore({ root: dir, clock: FIXED_CLOCK });
  const service = createSpecService({ root: dir, clock: FIXED_CLOCK, actor: HUMAN });
  async function run(drafts, scope = VAGUE_ONLY) {
    const project = await store.readProject();
    let changed = false;
    const ctx = {
      now: FIXED_TIME, actor: HUMAN, store,
      nextId(prefix) {
        project.counters[prefix] += 1;
        changed = true;
        return formatId(prefix, project.counters[prefix]);
      }
    };
    const outcome = await recordFindings(ctx, drafts, { scope });
    if (changed) await store.writeProject(project);
    for (const file of outcome.files) await store.writeItem({ item: file.value, expectedVersion: file.expectedVersion });
    await store.writeCache(FINDINGS_INDEX, outcome.index);
    return outcome;
  }
  return { dir, store, service, run };
}

describe("fingerprint", () => {
  test("normalize collapses case, space, digits", () => {
    assert.equal(normalizeMessage("  Took 30  Days "), "took # days");
  });

  test("fingerprint ignores target order", () => {
    const base = { detector: "review.contradiction", message: "m", fingerprintKey: "k" };
    assert.equal(findingFingerprint({ ...base, targets: ["B", "A"] }), findingFingerprint({ ...base, targets: ["A", "B"] }));
  });

  test("fingerprint prefers key over message", () => {
    const base = { detector: "review.vague-term", targets: ["REQ-0001"], fingerprintKey: "fast" };
    assert.equal(findingFingerprint({ ...base, message: "one" }), findingFingerprint({ ...base, message: "two" }));
    assert.notEqual(
      findingFingerprint({ detector: "d", targets: ["A"], message: "one" }),
      findingFingerprint({ detector: "d", targets: ["A"], message: "two" })
    );
  });

  test("fingerprint format", () => {
    assert.match(findingFingerprint(draft()), /^sha256:[0-9a-f]{64}$/);
  });
});

describe("recordFindings", () => {
  test("creates with stored shape", async () => {
    const { run } = await setup();
    const outcome = await run([draft()]);
    assert.equal(outcome.created, 1);
    const { item } = outcome.findings[0];
    assert.equal(item.id, "FIND-0001");
    assert.equal(item.status, "proposed");
    assert.equal(item.source, "inferred");
    assert.equal(item.confidence, 0.6);
    assert.equal(item.state, "open");
    assert.equal(item.fingerprint, findingFingerprint(draft()));
    assert.equal(item.title, "ambiguity: Vague term 'fast' has no measurable limit.");
    assert.deepEqual(item.history.map((entry) => entry.action), ["create"]);
    assert.ok(validateItem(item));
  });

  test("second run unchanged", async () => {
    const { run } = await setup();
    await run([draft()]);
    const second = await run([draft()]);
    assert.equal(second.unchanged, 1);
    assert.equal(second.created, 0);
    assert.deepEqual(second.files, []);
  });

  // Spec 021 FR-003: sync passes the findings it has already listed under its lock.
  test("recordFindings uses the stored findings it is given", async () => {
    const { store, run } = await setup();
    await run([draft()]);
    const stored = await store.listItems({ type: "finding" });
    const ctx = {
      now: FIXED_TIME, actor: HUMAN,
      store: { ...store, listItems: () => assert.fail("the stored findings were listed again") },
      nextId: () => assert.fail("no new finding expected")
    };
    const outcome = await recordFindings(ctx, [draft({ severity: "high" })], { scope: VAGUE_ONLY, stored });
    assert.equal(outcome.updated, 1);
    assert.equal(outcome.files[0].value.id, stored[0].id);
    assert.equal(outcome.files[0].expectedVersion, stored[0].version);
  });

  test("changed severity updates", async () => {
    const { run } = await setup();
    await run([draft()]);
    const second = await run([draft({ severity: "high" })]);
    assert.equal(second.updated, 1);
    assert.equal(second.findings[0].item.version, 2);
    assert.equal(second.findings[0].item.severity, "high");
  });

  test("fixed reopens", async () => {
    const { run, service } = await setup();
    await run([draft()]);
    await service.resolveFinding("FIND-0001", { resolution: "fixed", rationale: "Reworded" });
    const again = await run([draft()]);
    assert.equal(again.reopened, 1);
    const { item } = again.findings[0];
    assert.equal(item.state, "open");
    assert.equal(item.resolution, null);
    assert.equal(item.resolutionRationale, null);
    assert.equal(item.history.at(-1).action, "reopen");
  });

  test("accepted-risk suppressed", async () => {
    const { run, service, store } = await setup();
    await run([draft()]);
    await service.resolveFinding("FIND-0001", { resolution: "accepted-risk", rationale: "Marketing text" });
    const again = await run([draft()]);
    assert.equal(again.suppressed, 1);
    assert.deepEqual(again.findings, []);
    assert.equal((await store.readItem("FIND-0001")).state, "resolved");
  });

  test("auto-resolve in scope only", async () => {
    const { run, store } = await setup();
    await run([draft()]);
    const outside = await run([], { detectors: ["review.vague-term"], targets: ["REQ-0002"] });
    assert.equal(outside.autoResolved, 0);
    assert.equal((await store.readItem("FIND-0001")).state, "open");
    const whole = await run([], VAGUE_ONLY);
    assert.equal(whole.autoResolved, 1);
    const item = await store.readItem("FIND-0001");
    assert.equal(item.state, "resolved");
    assert.equal(item.resolution, "fixed");
    assert.equal(item.updatedBy.kind, "system");
    assert.match(item.resolutionRationale, /^Not detected by review run at /);
  });

  test("auto-resolve needs detector in scope", async () => {
    const { run } = await setup();
    await run([draft()]);
    const outcome = await run([], { detectors: ["review.duplicate"], targets: null });
    assert.equal(outcome.autoResolved, 0);
  });

  test("whole-store run leaves doc findings open", async () => {
    const { run } = await setup();
    await run([draft({ targets: ["doc:docs/requirements.md#REQ-130"] })]);
    assert.equal((await run([], VAGUE_ONLY)).autoResolved, 0);
    const listed = await run([], { detectors: ["review.vague-term"], targets: ["doc:docs/requirements.md#REQ-130"] });
    assert.equal(listed.autoResolved, 1);
  });

  test("index rebuilt", async () => {
    const { run, dir } = await setup();
    await run([draft()]);
    await rm(join(dir, ".spec", ".cache", FINDINGS_INDEX), { force: true });
    const again = await run([draft()]);
    assert.equal(again.unchanged, 1);
    assert.equal(again.created, 0);
  });
});
