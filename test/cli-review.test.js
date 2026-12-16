// Spec 012 T014: the review, validate, findings and findings resolve commands.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { parseJson, runCli } from "./helpers/cli.js";
import { copyFixture, snapshotSpec } from "./helpers/spec-fixture.js";

async function withFixture(fn) {
  const fixture = await copyFixture();
  try {
    return await fn(fixture.dir);
  } finally {
    await fixture.cleanup();
  }
}

async function findingFiles(dir) {
  try {
    return await readdir(join(dir, ".spec", "items", "finding"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

describe("cli review", () => {
  test("review exits 10 on high", () => withFixture(async (cwd) => {
    const result = await runCli(["review", "docs/requirements.md"], { cwd });
    assert.equal(result.code, 10, result.stderr);
    assert.match(result.stdout, /FIND-0001 {2}high {2}contradiction/);
    assert.match(result.stdout, /8 created, 0 updated/);
  }));

  test("fail-on none exits 0", () => withFixture(async (cwd) => {
    const result = await runCli(["review", "docs/requirements.md", "--fail-on", "none"], { cwd });
    assert.equal(result.code, 0, result.stderr);
  }));

  test("bad fail-on", () => withFixture(async (cwd) => {
    const result = await runCli(["review", "--fail-on", "urgent"], { cwd });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /^error: VALIDATION_FAILED:/);
    assert.deepEqual(await findingFiles(cwd), []);
  }));

  test("review paths are relative to the working directory", () => withFixture(async (cwd) => {
    const result = await runCli(["review", "requirements.md", "--json", "--fail-on", "none"], { cwd: join(cwd, "docs") });
    assert.equal(result.code, 0, result.stdout);
    assert.deepEqual(parseJson(result.stdout).result.scope.paths, ["docs/requirements.md"]);
  }));

  test("validate writes nothing", () => withFixture(async (cwd) => {
    const before = await snapshotSpec(cwd);
    // The fixture holds REQ-0004, which contradicts REQ-0001 (spec 014), so a store-wide review finds a high finding.
    const result = await runCli(["validate"], { cwd });
    assert.equal(result.code, 10, result.stdout + result.stderr);
    assert.match(result.stdout, /contradiction {2}REQ-0001, REQ-0004/);
    assert.match(result.stdout, /^dry run: /m);
    assert.deepEqual(await findingFiles(cwd), []);
    assert.deepEqual(await snapshotSpec(cwd), before);
    assert.equal((await runCli(["validate", "--fail-on", "critical"], { cwd })).code, 0);
  }));

  test("findings lists and filters", () => withFixture(async (cwd) => {
    await runCli(["review", "docs/requirements.md"], { cwd });
    const result = await runCli(["findings", "--severity", "high"], { cwd });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^FIND-0001 {2}open {2}high {2}contradiction: /);
    assert.equal(result.stdout.trim().split("\n").length, 1);
  }));

  test("findings resolve", () => withFixture(async (cwd) => {
    await runCli(["review", "docs/requirements.md"], { cwd });
    const result = await runCli(["findings", "resolve", "FIND-0001", "--resolution", "false-positive", "--rationale", "Test", "--json"], { cwd });
    assert.equal(result.code, 0, result.stdout);
    assert.equal(parseJson(result.stdout).result.item.state, "resolved");
  }));

  test("review add still reviews an item", () => withFixture(async (cwd) => {
    const result = await runCli(["review", "add", "REQ-0001", "--verdict", "comment", "--comment", "Looks fine", "--json"], { cwd });
    assert.equal(result.code, 0, result.stdout);
    assert.equal(parseJson(result.stdout).result.review.verdict, "comment");
  }));
});
