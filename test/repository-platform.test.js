import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SCAN_SETTINGS, scanRepository, walkSourceFiles } from "../src/repository-platform.js";

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "speccraft-scan-"));
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeFiles(root, count) {
  for (let index = 0; index < count; index += 1) {
    const name = `file-${String(index).padStart(4, "0")}.js`;
    await writeFile(join(root, name), `export const value = ${JSON.stringify(name)};`);
  }
}

test("scans a stable lexical subset before enforcing the file cap", () => withRoot(async (root) => {
  await writeFiles(root, 2001);
  const first = await scanRepository(root, { maxFiles: 2000 });
  const second = await scanRepository(root, { maxFiles: 2000 });
  assert.equal(first.files.length, 2000);
  assert.equal(first.truncated, true);
  assert.equal(first.files[0].path, "file-0000.js");
  assert.equal(first.files.at(-1).path, "file-1999.js");
  assert.deepEqual(second.files.map((file) => file.path), first.files.map((file) => file.path));
  assert.equal(second.revision, first.revision);
}));

test("an uncapped scan is not truncated", () => withRoot(async (root) => {
  await writeFile(join(root, "a.js"), "export const a = 1;");
  await writeFile(join(root, "notes.md"), "not scanned");
  assert.equal((await scanRepository(root)).truncated, false);
}));

// ---------- spec 016 T001 ----------

test("default cap is 10000", async () => {
  assert.deepEqual(DEFAULT_SCAN_SETTINGS, { maxFiles: 10000, maxFileBytes: 512000 });
  await withRoot(async (root) => {
    await writeFiles(root, 2001);
    const scan = await scanRepository(root);
    assert.equal(scan.files.length, 2001);
    assert.equal(scan.truncated, false);
  });
});

test("maxFiles 3 on 5 files returns 3 files and truncated true", () => withRoot(async (root) => {
  await writeFiles(root, 5);
  const scan = await scanRepository(root, { maxFiles: 3 });
  assert.deepEqual(scan.files.map((file) => file.path), ["file-0000.js", "file-0001.js", "file-0002.js"]);
  assert.equal(scan.truncated, true);
}));

// The walk stats a directory's files together (spec 019 benchmark); order, size skips and the cap stay as before.
test("concurrent stats keep walk order, size skips and the cap", () => withRoot(async (root) => {
  await mkdir(join(root, "b-dir"));
  await writeFile(join(root, "a.js"), "export const a = 1;");
  await writeFile(join(root, "b-dir", "x.js"), "export const x = 1;");
  await writeFile(join(root, "big.js"), `export const big = "${"x".repeat(200)}";`);
  await writeFile(join(root, "c.js"), "export const c = 1;");
  await writeFile(join(root, "d.js"), "export const d = 1;");
  const all = await walkSourceFiles(root, { maxFileBytes: 100 });
  assert.deepEqual(all.files.map((file) => file.path), ["a.js", "b-dir/x.js", "c.js", "d.js"]);
  assert.equal(all.truncated, false);
  const capped = await walkSourceFiles(root, { maxFiles: 3, maxFileBytes: 100 });
  assert.deepEqual(capped.files.map((file) => file.path), ["a.js", "b-dir/x.js", "c.js"]);
  assert.equal(capped.truncated, true);
}));

test("paths limits the walk", () => withRoot(async (root) => {
  await mkdir(join(root, "src", "lib"), { recursive: true });
  await mkdir(join(root, "other"));
  await writeFile(join(root, "src", "a.js"), "export const a = 1;");
  await writeFile(join(root, "src", "lib", "b.js"), "export const b = 1;");
  await writeFile(join(root, "other", "c.js"), "export const c = 1;");
  await writeFile(join(root, "top.js"), "export const t = 1;");
  const scan = await scanRepository(root, { paths: ["top.js", "src", "missing.js"] });
  assert.deepEqual(scan.files.map((file) => file.path), ["src/a.js", "src/lib/b.js", "top.js"]);
  const full = await scanRepository(root);
  assert.deepEqual(full.files.map((file) => file.path), ["other/c.js", "src/a.js", "src/lib/b.js", "top.js"]);
}));

test("no options matches old output plus truncated false", () => withRoot(async (root) => {
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "a.js"), "export const a = 1;\n");
  await writeFile(join(root, "b.py"), "def b():\n    return 1\n");
  const scan = await scanRepository(root);
  assert.deepEqual(Object.keys(scan).sort(), ["files", "revision", "root", "truncated"]);
  assert.equal(scan.truncated, false);
  assert.deepEqual(scan.files.map((file) => Object.keys(file).sort()), [
    ["bytes", "content", "hash", "language", "path"], ["bytes", "content", "hash", "language", "path"]
  ]);
  assert.deepEqual(scan.files.map((file) => [file.path, file.language]), [["b.py", "python"], ["src/a.js", "javascript"]]);
}));

test("file over maxFileBytes is skipped", () => withRoot(async (root) => {
  await writeFile(join(root, "small.js"), "export const s = 1;");
  await writeFile(join(root, "large.js"), `export const l = "${"x".repeat(2000)}";`);
  const scan = await scanRepository(root, { maxFileBytes: 1024 });
  assert.deepEqual(scan.files.map((file) => file.path), ["small.js"]);
  assert.equal(scan.truncated, false);
}));

test("walkSourceFiles lists files without reading them", () => withRoot(async (root) => {
  await writeFile(join(root, "a.js"), "export const a = 1;");
  const listing = await walkSourceFiles(root);
  assert.equal(listing.files.length, 1);
  assert.equal(listing.files[0].path, "a.js");
  assert.equal(typeof listing.files[0].mtimeMs, "number");
  assert.equal("content" in listing.files[0], false);
}));
