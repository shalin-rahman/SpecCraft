import test, { after } from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileJobQueue } from "../src/file-job-queue.js";

const roots = [];
after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function tempRoot() {
  const root = await mkdtemp(join(tmpdir(), "speccraft-queue-"));
  roots.push(root);
  return root;
}

const present = (path) => access(path).then(() => true, () => false);

test("lockPath option sets the lock file", async () => {
  const root = await tempRoot();
  const filePath = join(root, "store", "project.json");
  const lockPath = join(root, "store", ".lock");
  const queue = new FileJobQueue(filePath, { lockPath });
  await queue.withLock(async () => {
    assert.equal(await present(lockPath), true);
    assert.equal(await present(`${filePath}.lock`), false);
  });
  assert.equal(await present(lockPath), false);
});

test("default lock path is unchanged", async () => {
  const root = await tempRoot();
  const filePath = join(root, "jobs.jsonl");
  const queue = new FileJobQueue(filePath);
  assert.equal(queue.lockPath, `${filePath}.lock`);
  await queue.withLock(async () => {
    assert.equal(await present(`${filePath}.lock`), true);
  });
});

test("isPendingDelete treats EPERM and EACCES as lock contention only on Windows", async () => {
  const { isPendingDelete } = await import("../src/file-job-queue.js");
  assert.equal(isPendingDelete({ code: "EPERM" }, "win32"), true);
  assert.equal(isPendingDelete({ code: "EACCES" }, "win32"), true);
  assert.equal(isPendingDelete({ code: "ENOENT" }, "win32"), false);
  assert.equal(isPendingDelete({ code: "EPERM" }, "linux"), false);
  assert.equal(isPendingDelete({ code: "EACCES" }, "darwin"), false);
});
