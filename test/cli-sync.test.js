// Spec 014 T012: the sync and verify commands.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJson, runCli } from "./helpers/cli.js";
import { createSpecService } from "../src/spec-service.js";
import { FIXED_CLOCK, HUMAN, auditCount, copyFixture, snapshotSpec } from "./helpers/spec-fixture.js";

async function withFixture(run) {
  const { dir, cleanup } = await copyFixture();
  try {
    await run(dir);
  } finally {
    await cleanup();
  }
}

// The fixed fixture (tasks T012): closeMembership checks the officer approval, LINK-0005 and LINK-0006 are rejected,
// and REQ-0002, REQ-0003 and REQ-0004 are deprecated. Done through the service, as a person would.
async function fixFixture(dir) {
  const file = join(dir, "src", "membership.js");
  await writeFile(file, (await readFile(file, "utf8")).replace(
    "  if (member.balance !== 0) throw new Error(\"Outstanding balance must be zero\");\n",
    "  if (member.balance !== 0) throw new Error(\"Outstanding balance must be zero\");\n" +
    "  if (!member.officerApproval) throw new Error(\"Officer approval must be recorded\");\n"
  ));
  const service = createSpecService({ root: dir, actor: HUMAN, clock: FIXED_CLOCK });
  for (const id of ["LINK-0005", "LINK-0006"]) await service.transitionLink(id, { action: "reject", rationale: "Resolved" });
  for (const id of ["REQ-0002", "REQ-0003", "REQ-0004"]) await service.transition(id, { action: "deprecate", rationale: "Out of scope" });
}

test("verify exits 10 on fixture", () => withFixture(async (dir) => {
  const result = await runCli(["verify"], { cwd: dir });
  assert.equal(result.code, 10, result.stderr);
  assert.match(result.stdout, /^REQ-0002 {2}missing {2}high$/m);
  assert.match(result.stdout, /^worst high, fail-on high: failed$/m);
  assert.equal((await runCli(["verify", "--fail-on", "none"], { cwd: dir })).code, 0);
}));

test("verify exits 0 on fixed fixture", () => withFixture(async (dir) => {
  await fixFixture(dir);
  const result = await runCli(["verify", "--json"], { cwd: dir });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const value = parseJson(result.stdout);
  assert.equal(value.failed, false);
  assert.deepEqual(value.report.requirements.map((entry) => entry.id), ["REQ-0001"]);
  // The new check changes closeMembership, so EVD-0003 no longer matches: stale is medium, below the high gate.
  assert.equal(value.report.requirements[0].class, "stale");
  assert.equal(value.worst, "medium");
  assert.equal((await runCli(["verify", "--fail-on", "medium"], { cwd: dir })).code, 10);
}));

test("verify rejects an unknown --fail-on", () => withFixture(async (dir) => {
  const result = await runCli(["verify", "--fail-on", "severe", "--json"], { cwd: dir });
  assert.equal(result.code, 2);
  assert.equal(parseJson(result.stdout).error.code, "VALIDATION_FAILED");
}));

test("sync --json prints the report", () => withFixture(async (dir) => {
  const before = await auditCount(dir);
  const result = await runCli(["sync", "--json"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  const value = parseJson(result.stdout);
  assert.deepEqual(value.result.summary, { covered: 0, partial: 1, missing: 1, contradiction: 2, stale: 0, unverifiable: 0, undocumented: 4 });
  assert.equal(value.auditRecord.operation, "sync");
  assert.equal(await auditCount(dir), before + 1);
  assert.equal((await readdir(join(dir, ".spec", "items", "finding"))).length, 8);
}));

test("sync --dry-run writes nothing", () => withFixture(async (dir) => {
  const before = await snapshotSpec(dir);
  const result = await runCli(["sync", "--dry-run", "--paths", "src"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^REQ-0001 {2}partial {2}medium {2}unmatched-clause$/m);
  assert.match(result.stdout, /^dry run: 0 covered, 1 partial, 1 missing, 2 contradiction, 0 stale, 0 unverifiable, 4 undocumented$/m);
  assert.deepEqual(await snapshotSpec(dir), before);
}));
