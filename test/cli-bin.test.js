import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const BIN = join(REPO, "bin", "speccraft.js");
const VERSION = JSON.parse(await readFile(join(REPO, "package.json"), "utf8")).version;

test("bin help exits 0", () => {
  const stdout = execFileSync(process.execPath, [BIN, "--help"], { cwd: REPO, encoding: "utf8" });
  assert.match(stdout, /Usage: speccraft/);
});

test("bin version", () => {
  assert.equal(execFileSync(process.execPath, [BIN, "--version"], { cwd: REPO, encoding: "utf8" }), `${VERSION}\n`);
});

test("bin passes exit code", async () => {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-bin-"));
  try {
    const result = spawnSync(process.execPath, [BIN, "show", "REQ-1", "--root", dir], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 6, result.stderr);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
