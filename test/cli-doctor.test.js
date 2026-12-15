import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { doctorExitCode } from "../src/cli.js";
import { addRequirement, parseJson, runCli } from "./helpers/cli.js";
import { copyFixture } from "./helpers/spec-fixture.js";

async function withFixture(fn) {
  const fixture = await copyFixture();
  try {
    return await fn(fixture.dir);
  } finally {
    await fixture.cleanup();
  }
}

async function breakAuditRecord(dir, sequence) {
  const path = join(dir, ".spec", "audit.jsonl");
  const lines = (await readFile(path, "utf8")).split("\n");
  const record = JSON.parse(lines[sequence - 1]);
  record.summary = "edited by hand";
  lines[sequence - 1] = JSON.stringify(record);
  await writeFile(path, lines.join("\n"));
}

async function staleLock(dir) {
  const path = join(dir, ".spec", ".lock");
  await writeFile(path, "");
  const old = new Date(Date.now() - 11 * 60 * 1000);
  await utimes(path, old, old);
}

test("clean store passes", async () => {
  await withFixture(async (dir) => {
    const result = await runCli(["doctor"], { cwd: dir });
    assert.equal(result.code, 0, result.stdout);
    assert.ok(result.stdout.trimEnd().split("\n").every((line) => line.startsWith("ok")));
  });
});

test("broken audit line exits 7", async () => {
  await withFixture(async (dir) => {
    await addRequirement(dir, { title: "First" });
    await addRequirement(dir, { title: "Second" });
    await breakAuditRecord(dir, 2);
    const result = await runCli(["doctor"], { cwd: dir });
    assert.equal(result.code, 7);
    assert.match(result.stdout, /^FAIL  audit-chain  .*\b2\b/m);
  });
});

test("no store exits 6", async () => {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-doctor-"));
  try {
    const result = await runCli(["doctor", "--root", dir], { cwd: dir });
    assert.equal(result.code, 6);
    const failed = result.stdout.split("\n").filter((line) => line.startsWith("FAIL"));
    assert.deepEqual(failed.map((line) => line.split(/\s+/)[1]), ["store-initialized"]);
    assert.match(result.stdout, /^skip  audit-chain$/m);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stale lock exits 1", async () => {
  await withFixture(async (dir) => {
    await staleLock(dir);
    const result = await runCli(["doctor"], { cwd: dir });
    assert.equal(result.code, 1);
    assert.match(result.stdout, /^FAIL  lock  /m);
  });
});

test("data failure beats lock", async () => {
  await withFixture(async (dir) => {
    await addRequirement(dir, { title: "First" });
    await addRequirement(dir, { title: "Second" });
    await breakAuditRecord(dir, 2);
    await staleLock(dir);
    assert.equal((await runCli(["doctor"], { cwd: dir })).code, 7);
  });
});

test("doctor --json", async () => {
  await withFixture(async (dir) => {
    await staleLock(dir);
    const value = parseJson((await runCli(["doctor", "--json"], { cwd: dir })).stdout);
    assert.equal(value.ok, false);
    assert.ok(value.checks.every((check) => typeof check.name === "string"));
  });
});

test("doctor exit order", () => {
  const report = (...failed) => ({ checks: ["node-version", "store-initialized", "audit-chain", "lock"].map((name) => ({ name, ok: !failed.includes(name) })) });
  assert.equal(doctorExitCode(report()), 0);
  assert.equal(doctorExitCode(report("lock")), 1);
  assert.equal(doctorExitCode(report("node-version", "audit-chain")), 7);
  assert.equal(doctorExitCode(report("store-initialized", "audit-chain")), 6);
});
