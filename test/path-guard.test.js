import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveInsideRoot } from "../src/path-guard.js";

let dir;
let other;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "speccraft-guard-"));
  other = await mkdtemp(join(tmpdir(), "speccraft-other-"));
  await mkdir(join(dir, "a"));
  await writeFile(join(dir, "a", "b.txt"), "x");
  await writeFile(join(other, "f.txt"), "secret");
});

after(() => Promise.all([rm(dir, { recursive: true, force: true }), rm(other, { recursive: true, force: true })]));

const rejectsWith = (promise, code, check) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code);
  check?.(error);
  return true;
});

test("resolves inside root", async () => {
  const result = await resolveInsideRoot(dir, "a/b.txt");
  assert.equal(result.relative, "a/b.txt");
  assert.equal(result.absolute, join(dir, "a", "b.txt"));
});

test("rejects parent escape", async () => {
  await rejectsWith(resolveInsideRoot(dir, "../x"), "PATH_OUTSIDE_ROOT", (error) => assert.equal(error.details.path, "../x"));
});

test("rejects absolute outside", async () => {
  await rejectsWith(resolveInsideRoot(dir, resolve(dir, "..", "x")), "PATH_OUTSIDE_ROOT");
});

test("rejects symlink escape", async (t) => {
  try {
    await symlink(other, join(dir, "a", "link"), "junction");
  } catch (error) {
    if (error.code === "EPERM") return t.skip("symlink not permitted");
    throw error;
  }
  await rejectsWith(resolveInsideRoot(dir, "a/link/f.txt"), "PATH_OUTSIDE_ROOT");
});

test("mustExist", async () => {
  await rejectsWith(resolveInsideRoot(dir, "a/missing.txt", { mustExist: true }), "NOT_FOUND");
  const result = await resolveInsideRoot(dir, "a/missing.txt");
  assert.equal(result.relative, "a/missing.txt");
});

test("rejects NUL", async () => {
  await rejectsWith(resolveInsideRoot(dir, "a\0b"), "VALIDATION_FAILED");
});

test("root itself is allowed", async () => {
  const result = await resolveInsideRoot(dir, ".");
  assert.equal(result.relative, "");
});

// Spec 016 T002: impact accepts paths of files that were removed since the last sync.
test("removed file inside root passes without mustExist", async () => {
  const result = await resolveInsideRoot(dir, "a/gone/removed.js");
  assert.equal(result.relative, "a/gone/removed.js");
});

// Spec 015 T001: context reads code excerpts through the guard.
test("code excerpt path with ../ is rejected with PATH_OUTSIDE_ROOT", async () => {
  await assert.rejects(resolveInsideRoot(dir, "src/../../outside.js", { mustExist: true }), { code: "PATH_OUTSIDE_ROOT" });
});

test("missing excerpt file with mustExist gives NOT_FOUND", async () => {
  await assert.rejects(resolveInsideRoot(dir, "a/missing.js", { mustExist: true }), { code: "NOT_FOUND" });
});
