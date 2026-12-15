import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseJson, runCli } from "./helpers/cli.js";
import { snapshotSpec } from "./helpers/spec-fixture.js";

async function gitRepo(fn) {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-init-"));
  try {
    await mkdir(join(dir, ".git"));
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const hashFile = async (path) => createHash("sha256").update(await readFile(path)).digest("hex");

test("init creates the store", async () => {
  await gitRepo(async (dir) => {
    const result = await runCli(["init"], { cwd: dir });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^initialized /);
    for (const folder of ["items", "links", "changesets"]) assert.ok((await stat(join(dir, ".spec", folder))).isDirectory());
    assert.ok((await stat(join(dir, ".spec", "project.json"))).isFile());
    assert.equal((await stat(join(dir, ".spec", "audit.jsonl"))).size, 0);
    const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
    for (const line of [".spec/.cache/", ".spec/.lock", ".spec/audit.jsonl.lock"]) assert.ok(gitignore.split("\n").includes(line));
  });
});

test("init twice changes nothing", async () => {
  await gitRepo(async (dir) => {
    await runCli(["init"], { cwd: dir });
    const before = { spec: await snapshotSpec(dir), gitignore: await hashFile(join(dir, ".gitignore")) };
    const second = await runCli(["init"], { cwd: dir });
    assert.equal(second.code, 0);
    assert.equal(second.stdout, "already initialized\n");
    assert.deepEqual({ spec: await snapshotSpec(dir), gitignore: await hashFile(join(dir, ".gitignore")) }, before);
  });
});

test("init from subfolder uses repo root", async () => {
  await gitRepo(async (dir) => {
    await mkdir(join(dir, "pkg", "a"), { recursive: true });
    const result = await runCli(["init"], { cwd: join(dir, "pkg", "a") });
    assert.equal(result.code, 0, result.stderr);
    assert.ok((await stat(join(dir, ".spec", "project.json"))).isFile());
  });
});

test("init keeps existing gitignore lines", async () => {
  await gitRepo(async (dir) => {
    await writeFile(join(dir, ".gitignore"), "node_modules/\n");
    await runCli(["init"], { cwd: dir });
    assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), "node_modules/\n.spec/.cache/\n.spec/.lock\n.spec/audit.jsonl.lock\n");
  });
});

test("init --json", async () => {
  await gitRepo(async (dir) => {
    const result = await runCli(["init", "--json"], { cwd: dir });
    const value = parseJson(result.stdout);
    assert.equal(value.result.created, true);
    assert.ok(value.result.project);
    assert.ok(Array.isArray(value.writes));
    assert.equal(value.auditRecord, null);
  });
});

test("agent cannot init", async () => {
  await gitRepo(async (dir) => {
    const result = await runCli(["init"], { cwd: dir, env: { SPECCRAFT_AGENT_ID: "bot" } });
    assert.equal(result.code, 5);
    await assert.rejects(stat(join(dir, ".spec", "project.json")));
  });
});
