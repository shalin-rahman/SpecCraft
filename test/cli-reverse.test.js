// Spec 013 T009: the reverse command.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJson, runCli } from "./helpers/cli.js";
import { expectedReverse } from "./helpers/reverse-fixture.js";
import { createSpecService } from "../src/spec-service.js";
import { FIXED_CLOCK, HUMAN, copyFixture } from "./helpers/spec-fixture.js";

async function withFixture(run) {
  const { dir, cleanup } = await copyFixture();
  try {
    await run(dir);
  } finally {
    await cleanup();
  }
}

async function itemFiles(dir) {
  const root = join(dir, ".spec", "items");
  const files = [];
  for (const folder of await readdir(root)) files.push(...(await readdir(join(root, folder))).map((name) => `${folder}/${name}`));
  return files.sort();
}

test("reverse prints json", () => withFixture(async (dir) => {
  const expected = await expectedReverse(dir);
  const result = await runCli(["reverse", "--json"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(parseJson(result.stdout).result.candidates.length, expected.candidates);
}));

test("no store exits 6", async () => {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-cli-"));
  try {
    const result = await runCli(["reverse", "--root", dir, "--json"], { cwd: dir });
    assert.equal(result.code, 6);
    assert.equal(parseJson(result.stdout).error.code, "STORE_NOT_INITIALIZED");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reverse with kinds", () => withFixture(async (dir) => {
  const result = await runCli(["reverse", "src/routes.js", "--kinds", "route", "--json"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(parseJson(result.stdout).result.candidates.length, 2);
}));

test("bad kind exits 2", () => withFixture(async (dir) => {
  const result = await runCli(["reverse", "--kinds", "class"], { cwd: dir });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /kinds\[0\]/);
}));

test("dry run", () => withFixture(async (dir) => {
  const before = await itemFiles(dir);
  const result = await runCli(["reverse", "--dry-run"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /dry run: \d+ created, \d+ skipped/);
  assert.deepEqual(await itemFiles(dir), before);
}));

test("reverse guard kind", () => withFixture(async (dir) => {
  const result = await runCli(["reverse", "--kinds", "guard", "--json"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(parseJson(result.stdout).result.candidates.length, 4);
}));

test("replaces shown", () => withFixture(async (dir) => {
  const service = createSpecService({ root: dir, clock: FIXED_CLOCK, actor: HUMAN });
  const first = await service.reverse({});
  const key = "requirement|src/membership.js#reopenMembership";
  const id = first.result.candidates.find((entry) => entry.key === key).id;
  await service.transition(id, { action: "reject", rationale: "Not a requirement" });
  const file = join(dir, "src", "membership.js");
  await writeFile(file, (await readFile(file, "utf8")).replace("state: \"ACTIVE\", closedAt: null", "state: \"REOPENED\", closedAt: null"));

  const result = await runCli(["reverse"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  const row = result.stdout.split(/\r?\n/).find((line) => line.includes(key) && line.startsWith("REQ-"));
  assert.ok(row?.endsWith(`(replaces ${id})`), result.stdout);
}));
