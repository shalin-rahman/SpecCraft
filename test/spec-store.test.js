import test, { after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createSpecStore, recordCacheStats, watchStore } from "../src/spec-store.js";
import { stableStringify } from "../src/stable-json.js";
import { validateItem } from "../src/spec-schema.js";

const FIXTURE_ROOT = fileURLToPath(new URL("./fixtures/membership-app", import.meta.url));
const T = "2026-11-27T10:00:00.000Z";
const clock = () => new Date(T);
const owner = { id: "tester", kind: "human" };

const roots = [];
after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function tempRoot() {
  const root = await mkdtemp(join(tmpdir(), "speccraft-"));
  roots.push(root);
  return root;
}

async function freshStore() {
  const root = await tempRoot();
  const store = createSpecStore({ root, clock });
  await store.init({ name: "demo" });
  return { root, store };
}

function requirement(id, extra = {}) {
  return {
    id, type: "requirement", title: `Requirement ${id}`, statement: `Statement for ${id}.`,
    status: "approved", source: "human", confidence: 1, kind: "functional", priority: "medium",
    tags: [], evidence: [], reviews: [], history: [],
    createdAt: T, updatedAt: T, createdBy: owner, updatedBy: owner,
    ...extra
  };
}

function rule(id, extra = {}) {
  return {
    id, type: "rule", title: `Rule ${id}`, statement: "A rule.", status: "approved", source: "human", confidence: 1,
    ruleKind: "policy", condition: "always", consequence: "allowed",
    createdAt: T, updatedAt: T, createdBy: owner, updatedBy: owner, ...extra
  };
}

function link(id, extra = {}) {
  return {
    id, from: "REQ-0001", to: "RULE-0001", type: "governed-by", status: "approved", source: "human", confidence: 1,
    evidence: [], rationale: "test", createdAt: T, updatedAt: T, createdBy: owner, updatedBy: owner, ...extra
  };
}

async function snapshot(root) {
  const result = {};
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else result[relative(root, path)] = { bytes: await readFile(path, "utf8"), mtimeMs: (await stat(path)).mtimeMs };
    }
  }
  await walk(join(root, ".spec"));
  result[".gitignore"] = { bytes: await readFile(join(root, ".gitignore"), "utf8"), mtimeMs: (await stat(join(root, ".gitignore"))).mtimeMs };
  return result;
}

const present = (path) => stat(path).then(() => true, () => false);
const rejectsWith = (promise, code, check) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code, error.message);
  check?.(error);
  return true;
});

// ---------- fixture ----------

test("fixture store is valid", async () => {
  const store = createSpecStore({ root: FIXTURE_ROOT, clock });
  const items = await store.listItems();
  assert.equal(items.length, 13);
  for (const item of items) validateItem(item);
  assert.equal((await store.listLinks()).length, 7);
  assert.equal((await store.readProject()).counters.LINK, 7);
});

// Spec 014 T001: the fixture extension (REQ-0004, EVD-0004 to EVD-0006, LINK-0005 to LINK-0007).
test("fixture loads with no validation errors", async () => {
  const store = createSpecStore({ root: FIXTURE_ROOT, clock });
  const ids = (await store.listItems()).map((item) => item.id).sort();
  assert.deepEqual(ids, ["API-0001", "EVD-0001", "EVD-0002", "EVD-0003", "EVD-0004", "EVD-0005", "EVD-0006",
    "REQ-0001", "REQ-0002", "REQ-0003", "REQ-0004", "RULE-0001", "WF-0001"]);
  const links = (await store.listLinks()).map((link) => link.id).sort();
  assert.deepEqual(links, ["LINK-0001", "LINK-0002", "LINK-0003", "LINK-0004", "LINK-0005", "LINK-0006", "LINK-0007"]);
  const counters = (await store.readProject()).counters;
  assert.deepEqual([counters.REQ, counters.EVD, counters.LINK], [4, 6, 7]);
});

// ---------- T005 init, project, ids, lock ----------

test("init creates layout", async () => {
  const root = await tempRoot();
  const store = createSpecStore({ root, clock });
  const result = await store.init({ name: "demo" });
  assert.equal(result.created, true);
  for (const path of ["project.json", "items", "links", "changesets", ".cache"]) {
    assert.ok(await present(join(root, ".spec", path)), path);
  }
  assert.equal((await stat(join(root, ".spec", "audit.jsonl"))).size, 0);
  const project = await store.readProject();
  assert.equal(project.name, "demo");
  assert.equal(project.createdAt, T);
  assert.equal(project.counters.REQ, 0);
});

test("init updates gitignore", async () => {
  const root = await tempRoot();
  await writeFile(join(root, ".gitignore"), "node_modules/\n");
  await createSpecStore({ root, clock }).init({ name: "demo" });
  const lines = (await readFile(join(root, ".gitignore"), "utf8")).split("\n");
  assert.equal(lines[0], "node_modules/");
  for (const entry of [".spec/.cache/", ".spec/.lock", ".spec/audit.jsonl.lock"]) {
    assert.equal(lines.filter((line) => line === entry).length, 1, entry);
  }
});

test("init is idempotent", async () => {
  const { root, store } = await freshStore();
  const before = await snapshot(root);
  const second = await store.init({ name: "demo" });
  assert.equal(second.created, false);
  assert.deepEqual(second.writes, []);
  assert.deepEqual(await snapshot(root), before);
});

test("init keeps existing items", async () => {
  const root = await tempRoot();
  const file = join(root, ".spec", "items", "requirement", "REQ-0001.json");
  await mkdir(join(root, ".spec", "items", "requirement"), { recursive: true });
  await writeFile(file, JSON.stringify(requirement("REQ-0001", { version: 1 })));
  const before = await readFile(file, "utf8");
  const store = createSpecStore({ root, clock });
  await store.init({ name: "demo" });
  assert.equal(await readFile(file, "utf8"), before);
  // The counter is seeded from the existing file, so the next ID is not reused.
  assert.equal(await store.withLock(() => store.nextId("REQ")), "REQ-0002");
});

test("read before init", async () => {
  const store = createSpecStore({ root: await tempRoot(), clock });
  await rejectsWith(store.readProject(), "STORE_NOT_INITIALIZED");
  await rejectsWith(store.listItems(), "STORE_NOT_INITIALIZED");
  await rejectsWith(store.readItem("REQ-0001"), "STORE_NOT_INITIALIZED");
  assert.equal(await store.isInitialized(), false);
});

test("unsupported schemaVersion is corrupt", async () => {
  const { store, root } = await freshStore();
  const project = JSON.parse(await readFile(join(root, ".spec", "project.json"), "utf8"));
  await writeFile(join(root, ".spec", "project.json"), JSON.stringify({ ...project, schemaVersion: 2 }));
  await rejectsWith(store.readProject(), "STORE_CORRUPT", (error) => {
    assert.equal(error.details.reason, "unsupported schemaVersion 2");
    assert.equal(error.details.path, ".spec/project.json");
  });
});

test("relative root is rejected", () => {
  assert.throws(() => createSpecStore({ root: "relative/path" }), TypeError);
});

test("nextId increments and persists", async () => {
  const { root, store } = await freshStore();
  const ids = await store.withLock(async () => [await store.nextId("REQ"), await store.nextId("REQ")]);
  assert.deepEqual(ids, ["REQ-0001", "REQ-0002"]);
  assert.equal((await createSpecStore({ root, clock }).readProject()).counters.REQ, 2);
  await rejectsWith(store.nextId("XYZ"), "VALIDATION_FAILED");
});

test("lock file is .spec/.lock", async () => {
  const { root, store } = await freshStore();
  assert.equal(store.paths.lockFile, join(root, ".spec", ".lock"));
  await store.withLock(async () => {
    assert.equal(await present(join(root, ".spec", ".lock")), true);
    assert.equal(await present(join(root, ".spec", "store.lock")), false);
  });
  assert.equal(await present(join(root, ".spec", ".lock")), false);
});

test("gitignore with trailing-slash-less cache line", async () => {
  const root = await tempRoot();
  await writeFile(join(root, ".gitignore"), ".spec/.cache\n");
  await createSpecStore({ root, clock }).init({ name: "demo" });
  const lines = (await readFile(join(root, ".gitignore"), "utf8")).split("\n");
  assert.equal(lines.filter((line) => line.startsWith(".spec/.cache")).length, 1);
});

test("parallel nextId never repeats", async () => {
  const { root, store } = await freshStore();
  const other = createSpecStore({ root, clock });
  const ids = await Promise.all(Array.from({ length: 20 }, (_, index) => {
    const target = index % 2 ? store : other;
    return target.withLock(() => target.nextId("REQ"));
  }));
  assert.equal(new Set(ids).size, 20);
});

// ---------- T006 items ----------

test("stable serialization", async () => {
  const { root, store } = await freshStore();
  const item = requirement("REQ-0001");
  await store.writeItem({ item, expectedVersion: 0 });
  const file = join(root, ".spec", "items", "requirement", "REQ-0001.json");
  const first = await readFile(file, "utf8");
  const reversed = Object.fromEntries(Object.entries(item).reverse());
  await store.writeItem({ item: reversed, expectedVersion: 1 });
  const second = await readFile(file, "utf8");
  assert.ok(first.endsWith("}\n") && !first.includes("\r"));
  const a = first.split("\n");
  const b = second.split("\n");
  assert.equal(a.length, b.length);
  const changed = a.map((line, index) => (line === b[index] ? null : index)).filter((index) => index !== null);
  assert.deepEqual(changed.map((index) => b[index].trim()), ['"version": 2']);
});

test("byte identical for equal input", async () => {
  const one = await freshStore();
  const two = await freshStore();
  await one.store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  await two.store.writeItem({ item: Object.fromEntries(Object.entries(requirement("REQ-0001")).reverse()), expectedVersion: 0 });
  const path = join(".spec", "items", "requirement", "REQ-0001.json");
  assert.equal(await readFile(join(one.root, path), "utf8"), await readFile(join(two.root, path), "utf8"));
});

test("create with expectedVersion 0", async () => {
  const { store } = await freshStore();
  const written = await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  assert.equal(written.version, 1);
  await rejectsWith(store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 }), "VERSION_CONFLICT");
});

test("concurrent update conflict", async () => {
  const { store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const results = await Promise.allSettled([
    store.withLock(() => store.writeItem({ item: requirement("REQ-0001", { title: "First" }), expectedVersion: 1 })),
    store.withLock(() => store.writeItem({ item: requirement("REQ-0001", { title: "Second" }), expectedVersion: 1 }))
  ]);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(fulfilled[0].value.version, 2);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, "VERSION_CONFLICT");
  assert.deepEqual(rejected[0].reason.details, { id: "REQ-0001", expectedVersion: 1, currentVersion: 2 });
});

test("invalid item not written", async () => {
  const { root, store } = await freshStore();
  await rejectsWith(store.writeItem({ item: requirement("REQ-0001", { status: "done" }), expectedVersion: 0 }), "VALIDATION_FAILED");
  assert.equal(await present(join(root, ".spec", "items", "requirement", "REQ-0001.json")), false);
});

test("id mismatch is corrupt", async () => {
  const { root, store } = await freshStore();
  await mkdir(join(root, ".spec", "items", "requirement"), { recursive: true });
  await writeFile(join(root, ".spec", "items", "requirement", "REQ-0001.json"), JSON.stringify(requirement("REQ-0002", { version: 1 })));
  await rejectsWith(store.readItem("REQ-0001"), "STORE_CORRUPT", (error) => {
    assert.equal(error.details.reason, "id mismatch");
    assert.equal(error.details.path, ".spec/items/requirement/REQ-0001.json");
  });
});

test("item in the wrong type folder is corrupt", async () => {
  const { root, store } = await freshStore();
  await mkdir(join(root, ".spec", "items", "rule"), { recursive: true });
  await writeFile(join(root, ".spec", "items", "rule", "REQ-0001.json"), JSON.stringify(requirement("REQ-0001", { version: 1 })));
  await rejectsWith(store.listItems(), "STORE_CORRUPT", (error) => assert.equal(error.details.reason, "type folder mismatch"));
});

test("not found", async () => {
  const { store } = await freshStore();
  await rejectsWith(store.readItem("REQ-0099"), "NOT_FOUND");
});

test("id with ../ is rejected with VALIDATION_FAILED", async () => {
  const { store } = await freshStore();
  await rejectsWith(store.readItem("../REQ-0001"), "VALIDATION_FAILED");
  await rejectsWith(store.readLink("../../x"), "VALIDATION_FAILED");
  await rejectsWith(store.readChangeset("CS-0001/.."), "VALIDATION_FAILED");
  await rejectsWith(store.writeItem({ item: requirement("../../REQ-0001"), expectedVersion: 0 }), "VALIDATION_FAILED");
});

test("stale expectedVersion", async () => {
  const { store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  await rejectsWith(store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 5 }), "VERSION_CONFLICT",
    (error) => assert.equal(error.details.currentVersion, 1));
});

test("list on empty store", async () => {
  const { store } = await freshStore();
  assert.deepEqual(await store.listItems(), []);
  assert.deepEqual(await store.listLinks(), []);
  assert.deepEqual(await store.listChangesets(), []);
});

test("list filters and sorts", async () => {
  const { store } = await freshStore();
  await store.writeItem({ item: rule("RULE-0001"), expectedVersion: 0 });
  await store.writeItem({ item: requirement("REQ-0010", { status: "deprecated" }), expectedVersion: 0 });
  await store.writeItem({ item: requirement("REQ-0002"), expectedVersion: 0 });
  assert.deepEqual((await store.listItems({ type: "requirement", status: "approved" })).map((item) => item.id), ["REQ-0002"]);
  assert.deepEqual((await store.listItems()).map((item) => item.id), ["REQ-0002", "REQ-0010", "RULE-0001"]);
  await rejectsWith(store.listItems({ type: "nope" }), "VALIDATION_FAILED");
});

test("CRLF file is read", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const file = join(root, ".spec", "items", "requirement", "REQ-0001.json");
  await writeFile(file, (await readFile(file, "utf8")).replace(/\n/g, "\r\n"));
  assert.equal((await store.readItem("REQ-0001")).version, 1);
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 1 });
  assert.ok(!(await readFile(file, "utf8")).includes("\r"));
});

// SC-002's 2 s limit is measured by `npm run bench` (metric storeWriteListMs), not here: wall-clock limits fail
// at random while test files run in parallel. This test keeps the correctness part.
test("list 1000 items", async () => {
  const { store } = await freshStore();
  const ids = Array.from({ length: 1000 }, (_, index) => `REQ-${String(index + 1).padStart(4, "0")}`);
  for (let index = 0; index < ids.length; index += 50) {
    await Promise.all(ids.slice(index, index + 50).map((id) => store.writeItem({ item: requirement(id), expectedVersion: 0 })));
  }
  const items = await store.listItems();
  assert.equal(items.length, 1000);
  assert.equal(items[999].id, "REQ-1000");
});

test("record cache: a changed file is read again and callers get their own copies", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const file = join(root, ".spec", "items", "requirement", "REQ-0001.json");
  const first = await store.readItem("REQ-0001");
  first.title = "changed by the caller";
  first.tags.push("x");
  const second = await store.readItem("REQ-0001");
  assert.equal(second.title, "Requirement REQ-0001");
  assert.deepEqual(second.tags, []);
  // An in-place edit of the same length, as an editor would save it.
  const text = await readFile(file, "utf8");
  const edited = text.replace("Requirement REQ-0001", "Requirement REQ-000X");
  assert.equal(edited.length, text.length);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(file, edited);
  assert.equal((await store.readItem("REQ-0001")).title, "Requirement REQ-000X");
  assert.equal((await store.listItems({ type: "requirement" }))[0].title, "Requirement REQ-000X");
});

test("record cache: a corrupt edit is still reported and a deleted file is gone", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  await store.writeItem({ item: requirement("REQ-0002"), expectedVersion: 0 });
  await store.listItems();
  const file = join(root, ".spec", "items", "requirement", "REQ-0001.json");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(file, "{ not json");
  await assert.rejects(store.readItem("REQ-0001"), (error) => error.code === "STORE_CORRUPT");
  await rm(file);
  assert.deepEqual((await store.listItems()).map((item) => item.id), ["REQ-0002"]);
  await assert.rejects(store.readItem("REQ-0001"), (error) => error.code === "NOT_FOUND");
});

test("record cache: revision is the same with a warm or a cleared cache", async () => {
  const { clearRecordCache, recordCacheStats } = await import("../src/spec-store.js");
  const { store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  await store.writeItem({ item: requirement("REQ-0002"), expectedVersion: 0 });
  const warm = await store.revision();
  clearRecordCache();
  assert.equal(await store.revision(), warm);
  await store.listItems();
  const before = recordCacheStats();
  await store.listItems();
  assert.equal(recordCacheStats().hits - before.hits, 2);
  assert.equal(recordCacheStats().misses - before.misses, 0);
  // Changing a file changes the revision even with a warm cache.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await store.writeItem({ item: requirement("REQ-0002", { title: "Retitled" }), expectedVersion: 1 });
  assert.notEqual(await store.revision(), warm);
});

test("record cache: shared reads are frozen and never leak into copies", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  await store.writeLink({ link: link("LINK-0001"), expectedVersion: 0 });
  const [shared] = await store.listItems({}, { shared: true });
  assert.ok(Object.isFrozen(shared) && Object.isFrozen(shared.tags));
  assert.throws(() => { shared.title = "changed"; }, TypeError);
  assert.throws(() => { shared.tags.push("x"); }, TypeError);
  // Shared readers get the same object; ordinary readers still get their own, writable copy.
  assert.equal((await store.listItems({}, { shared: true }))[0], shared);
  const copy = (await store.listItems())[0];
  assert.ok(!Object.isFrozen(copy));
  copy.title = "changed by the caller";
  assert.equal((await store.listItems({}, { shared: true }))[0].title, "Requirement REQ-0001");
  assert.ok(Object.isFrozen((await store.listLinks({}, { shared: true }))[0]));
  // An edit on disk replaces the shared record too.
  const file = join(root, ".spec", "items", "requirement", "REQ-0001.json");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(file, (await readFile(file, "utf8")).replace("Requirement REQ-0001", "Requirement REQ-000X"));
  assert.equal((await store.listItems({}, { shared: true }))[0].title, "Requirement REQ-000X");
});

test("record cache: revision from collected stats equals a fresh revision", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  await store.writeLink({ link: link("LINK-0001"), expectedVersion: 0 });
  // A stray file the listings skip is still part of the revision.
  await writeFile(join(root, ".spec", "items", "requirement", "notes.txt"), "kept");
  const stats = new Map();
  await store.listItems({}, { shared: true, stats });
  await store.listLinks({}, { shared: true, stats });
  assert.equal(stats.size, 2);
  assert.equal(await store.revision({ stats }), await store.revision());
});

// ---------- spec 020 read snapshots ----------

class FakeWatcher extends EventEmitter {
  closed = false;
  close() { this.closed = true; }
}

// watchStore with watchers the test controls; `watchers` maps each folder to its fake.
function fakeWatch(root, options = {}) {
  const watchers = new Map();
  const handle = watchStore(root, { ...options, watchImpl: (directory) => {
    const watcher = new FakeWatcher();
    watchers.set(directory, watcher);
    return watcher;
  } });
  return { handle, watchers };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sharedTitles = async (store) => (await store.listItems({ type: "requirement" }, { shared: true })).map((item) => item.title);

async function editInPlace(root, id, from, to) {
  const file = join(root, ".spec", "items", "requirement", `${id}.json`);
  const text = await readFile(file, "utf8");
  await pause(20);
  await writeFile(file, text.replace(from, to));
}

test("snapshot: repeated shared reads skip per-file checks", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  await store.writeItem({ item: requirement("REQ-0002"), expectedVersion: 0 });
  const { handle } = fakeWatch(root);
  try {
    await sharedTitles(store);
    const before = recordCacheStats();
    assert.deepEqual(await sharedTitles(store), ["Requirement REQ-0001", "Requirement REQ-0002"]);
    const after = recordCacheStats();
    assert.equal(after.snapshotHits - before.snapshotHits, 1);
    assert.equal(after.hits - before.hits, 0);
    assert.equal(after.misses - before.misses, 0);
    // The stats a snapshot returns keep revision({ stats }) equal to a fresh revision.
    const stats = new Map();
    await store.listItems({ type: "requirement" }, { shared: true, stats });
    assert.equal(stats.size, 2);
    assert.equal(await store.revision({ stats }), await store.revision());
  } finally {
    handle.close();
  }
});

test("snapshot: a write by another store is seen at once", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const { handle } = fakeWatch(root, { maxAgeMs: 60_000 });
  try {
    await sharedTitles(store);
    // Another store in this process: its write drops the folder snapshot.
    await createSpecStore({ root, clock }).writeItem({ item: requirement("REQ-0002"), expectedVersion: 0 });
    assert.equal((await sharedTitles(store)).length, 2);
    // Another process: no event arrives here, but the rename into the folder changes the folder's mtime.
    await sharedTitles(store);
    const folder = join(root, ".spec", "items", "requirement");
    const temporary = join(folder, "REQ-0003.json.other-process.tmp");
    await pause(20);
    await writeFile(temporary, stableStringify({ ...requirement("REQ-0003"), version: 1 }));
    await rename(temporary, join(folder, "REQ-0003.json"));
    assert.deepEqual((await sharedTitles(store)).at(-1), "Requirement REQ-0003");
  } finally {
    handle.close();
  }
});

test("snapshot: an in-place edit is seen after the watcher event", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  // Real fs.watch; the 3 s wait is below the 5 s maxAgeMs, so only the event can make the edit visible.
  const handle = watchStore(root);
  try {
    await sharedTitles(store);
    await sharedTitles(store);
    await editInPlace(root, "REQ-0001", "Requirement REQ-0001", "Requirement REQ-000X");
    const deadline = Date.now() + 3000;
    let titles = await sharedTitles(store);
    while (titles[0] !== "Requirement REQ-000X" && Date.now() < deadline) {
      await pause(25);
      titles = await sharedTitles(store);
    }
    assert.deepEqual(titles, ["Requirement REQ-000X"]);
  } finally {
    handle.close();
  }
});

test("snapshot: a missed event is covered by maxAgeMs", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const { handle } = fakeWatch(root, { maxAgeMs: 100 });
  try {
    await sharedTitles(store);
    await editInPlace(root, "REQ-0001", "Requirement REQ-0001", "Requirement REQ-000X");
    await pause(150);
    assert.deepEqual(await sharedTitles(store), ["Requirement REQ-000X"]);
  } finally {
    handle.close();
  }
});

test("snapshot: a watcher error falls back to per-file checks", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const { handle, watchers } = fakeWatch(root, { maxAgeMs: 60_000 });
  try {
    await sharedTitles(store);
    const watcher = watchers.get(join(root, ".spec", "items", "requirement"));
    watcher.emit("error", new Error("overflow"));
    assert.equal(watcher.closed, true);
    await editInPlace(root, "REQ-0001", "Requirement REQ-0001", "Requirement REQ-000X");
    const before = recordCacheStats().snapshotHits;
    assert.deepEqual(await sharedTitles(store), ["Requirement REQ-000X"]);
    assert.equal(recordCacheStats().snapshotHits, before);
  } finally {
    handle.close();
  }
});

test("snapshot: close stops snapshot use", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const { handle, watchers } = fakeWatch(root, { maxAgeMs: 60_000 });
  await sharedTitles(store);
  handle.close();
  assert.ok([...watchers.values()].every((watcher) => watcher.closed));
  const before = recordCacheStats().snapshotHits;
  await sharedTitles(store);
  assert.equal(recordCacheStats().snapshotHits, before);
});

test("snapshot: unshared reads never use a snapshot", async () => {
  const { root, store } = await freshStore();
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const { handle } = fakeWatch(root, { maxAgeMs: 60_000 });
  try {
    await store.listItems({ type: "requirement" });
    const before = recordCacheStats().snapshotHits;
    const [copy] = await store.listItems({ type: "requirement" });
    assert.ok(!Object.isFrozen(copy));
    assert.equal(recordCacheStats().snapshotHits, before);
  } finally {
    handle.close();
  }
});

// ---------- T007 links, change sets, cache, revision ----------

test("links round trip", async () => {
  const { root, store } = await freshStore();
  await store.writeLink({ link: link("LINK-0001"), expectedVersion: 0 });
  assert.deepEqual((await store.listLinks({ from: "REQ-0001" })).map((entry) => entry.id), ["LINK-0001"]);
  assert.deepEqual(await store.listLinks({ from: "REQ-0002" }), []);
  const removed = await store.removeLink("LINK-0001");
  assert.equal(removed.id, "LINK-0001");
  assert.equal(await present(join(root, ".spec", "links", "LINK-0001.json")), false);
  await rejectsWith(store.removeLink("LINK-0001"), "NOT_FOUND");
});

test("changeset round trip", async () => {
  const { store } = await freshStore();
  const changeset = {
    id: "CS-0001", title: "Raise priority", rationale: "Closure is critical", status: "open",
    operations: [{ op: "update", target: "REQ-0001", baseVersion: 1, patch: { priority: "critical" } }],
    reviews: [], appliedAt: null, appliedBy: null, conflicts: [],
    createdAt: T, updatedAt: T, createdBy: owner, updatedBy: owner
  };
  await store.writeChangeset({ changeset, expectedVersion: 0 });
  assert.deepEqual((await store.listChangesets({ status: "open" })).map((entry) => entry.id), ["CS-0001"]);
  assert.deepEqual(await store.listChangesets({ status: "applied" }), []);
  assert.equal((await store.readChangeset("CS-0001")).version, 1);
});

test("cache name guard", async () => {
  const { store } = await freshStore();
  await rejectsWith(store.writeCache("../x.json", {}), "VALIDATION_FAILED");
  assert.equal(await store.readCache("missing.json"), null);
  await store.writeCache("graph.json", { nodes: 1 });
  assert.deepEqual(await store.readCache("graph.json"), { nodes: 1 });
});

test("store revision", async () => {
  const { store } = await freshStore();
  const first = await store.revision();
  assert.match(first, /^sha256:[0-9a-f]{64}$/);
  assert.equal(await store.revision(), first);
  await store.writeItem({ item: requirement("REQ-0001"), expectedVersion: 0 });
  const afterItem = await store.revision();
  assert.notEqual(afterItem, first);
  await store.writeCache("graph.json", { a: 1 });
  await store.appendAudit({ actor: owner, operation: "item.create", target: "REQ-0001", summary: "create REQ-0001" });
  assert.equal(await store.revision(), afterItem);

  const copy = await tempRoot();
  await cp(FIXTURE_ROOT, copy, { recursive: true });
  const itemsDir = join(copy, ".spec", "items");
  for (const folder of await readdir(itemsDir)) {
    for (const name of await readdir(join(itemsDir, folder))) {
      const file = join(itemsDir, folder, name);
      await writeFile(file, (await readFile(file, "utf8")).replace(/\r?\n/g, "\r\n"));
    }
  }
  assert.equal(await createSpecStore({ root: copy, clock }).revision(), await createSpecStore({ root: FIXTURE_ROOT, clock }).revision());
});

// ---------- T008 audit ----------

const entry = (target, summary) => ({ actor: owner, operation: "item.update", target, beforeVersion: 1, afterVersion: 2, summary, idempotencyKey: null });

test("audit chain", async () => {
  const { store } = await freshStore();
  const records = [];
  for (const n of [1, 2, 3]) records.push(await store.appendAudit(entry("REQ-0001", `update ${n}`)));
  assert.deepEqual(records.map((record) => record.sequence), [1, 2, 3]);
  assert.equal(records[1].previousHash, records[0].hash);
  assert.deepEqual(await store.verifyAudit(), { ok: true, records: 3 });
});

test("caller cannot set chain fields", async () => {
  const { store } = await freshStore();
  const record = await store.appendAudit({ ...entry("REQ-0001", "x"), sequence: 99, hash: "x", previousHash: "y" });
  assert.equal(record.sequence, 1);
  assert.equal(record.previousHash, null);
  assert.match(record.hash, /^[0-9a-f]{64}$/);
});

test("tamper detected", async () => {
  const { root, store } = await freshStore();
  for (const n of [1, 2, 3]) await store.appendAudit(entry("REQ-0001", `update ${n}`));
  const file = join(root, ".spec", "audit.jsonl");
  const lines = (await readFile(file, "utf8")).split("\n");
  lines[1] = JSON.stringify({ ...JSON.parse(lines[1]), summary: "edited by hand" });
  await writeFile(file, lines.join("\n"));
  assert.deepEqual(await store.verifyAudit(), { ok: false, brokenAt: 2, reason: "hash mismatch" });
});

test("deleted line detected", async () => {
  const { root, store } = await freshStore();
  for (const n of [1, 2, 3]) await store.appendAudit(entry("REQ-0001", `update ${n}`));
  const file = join(root, ".spec", "audit.jsonl");
  const lines = (await readFile(file, "utf8")).split("\n");
  lines.splice(1, 1);
  await writeFile(file, lines.join("\n"));
  assert.deepEqual(await store.verifyAudit(), { ok: false, brokenAt: 3, reason: "previousHash mismatch" });
});

test("readAudit filters", async () => {
  const { store } = await freshStore();
  for (const n of [1, 2, 3, 4, 5]) await store.appendAudit(entry(n % 2 ? "REQ-0001" : "REQ-0002", `update ${n}`));
  assert.deepEqual((await store.readAudit({ since: 2, limit: 2 })).map((record) => record.sequence), [3, 4]);
  const forTarget = await store.readAudit({ target: "REQ-0001" });
  assert.deepEqual(forTarget.map((record) => record.sequence), [1, 3, 5]);
  await rejectsWith(store.readAudit({ limit: 1001 }), "VALIDATION_FAILED");
});

test("empty log", async () => {
  const { store } = await freshStore();
  assert.deepEqual(await store.verifyAudit(), { ok: true, records: 0 });
});
