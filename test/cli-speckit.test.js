// Spec 017 T011: `speccraft export`, `import` and `agents generate`.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cp, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson, runCli } from "./helpers/cli.js";
import { copyFixture } from "./helpers/spec-fixture.js";

const SPECKIT_FIXTURE = fileURLToPath(new URL("./fixtures/speckit", import.meta.url));
const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

async function fixture() {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  return dir;
}

test("cli export --json prints entries", async () => {
  const dir = await fixture();
  const { code, stdout, stderr } = await runCli(["export", "--target", "speckit", "--ids", "REQ-0001,REQ-0002", "--json"], { cwd: dir });
  assert.equal(code, 0, stderr);
  const { result } = parseJson(stdout);
  assert.deepEqual(result.entries.map((entry) => [entry.id, entry.action]), [["REQ-0001", "created"], ["REQ-0002", "created"]]);
  assert.equal((await readdir(join(dir, "specs"))).length, 2);
});

test("cli export prints one line per entry and honors --out", async () => {
  const dir = await fixture();
  const { code, stdout } = await runCli(["export", "--target", "speckit", "--out", "product-specs", "--ids", "REQ-0002"], { cwd: dir });
  assert.equal(code, 0);
  assert.equal(stdout, "created  product-specs/001-record-a-closure-reason/spec.md  REQ-0002\n");
});

test("cli export without --target speckit exits 2", async () => {
  const dir = await fixture();
  assert.equal((await runCli(["export"], { cwd: dir })).code, 2);
  assert.equal((await runCli(["export", "--target", "openapi"], { cwd: dir })).code, 2);
});

test("cli import with unknown source exits 2", async () => {
  const dir = await fixture();
  const { code, stdout } = await runCli(["import", "--source", "jira", "--json"], { cwd: dir });
  assert.equal(code, 2);
  assert.equal(parseJson(stdout).error.code, "VALIDATION_FAILED");
});

test("cli import --source speckit reads the specs folder", async () => {
  const dir = await fixture();
  await cp(SPECKIT_FIXTURE, join(dir, "specs"), { recursive: true });
  const { code, stdout } = await runCli(["import", "--source", "speckit"], { cwd: dir });
  assert.equal(code, 0);
  assert.match(stdout, /^\d+ created, 0 change sets, 0 unchanged, 1 skipped\n/);
  assert.match(stdout, /skipped {2}specs\/003-empty\/spec\.md {2}no-functional-requirements/);
});

test("cli agents generate --target claude writes only CLAUDE.md", async () => {
  const dir = await fixture();
  const { code, stdout } = await runCli(["agents", "generate", "--target", "claude"], { cwd: dir });
  assert.equal(code, 0);
  assert.equal(stdout, "created  CLAUDE.md\n");
  assert.match(await readFile(join(dir, "CLAUDE.md"), "utf8"), /claude mcp add speccraft/);
  await assert.rejects(readFile(join(dir, "AGENTS.md")), { code: "ENOENT" });
});
