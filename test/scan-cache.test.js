// Spec 016 T003-T005: scan cache, incremental scan and caching registry.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCodeGraph } from "../src/code-graph.js";
import { createDefaultParserRegistry } from "../src/parser-adapter.js";
import { scanRepository } from "../src/repository-platform.js";
import {
  PARSER_VERSION, SCAN_CACHE_VERSION, createCachingRegistry, incrementalScan, loadScanCache, saveScanCache
} from "../src/scan-cache.js";
import { stableStringify } from "../src/stable-json.js";

const SECRET_LINE = "export const apiKey = \"do-not-store-this-text\";\n";

async function withRepo(fn) {
  const root = await mkdtemp(join(tmpdir(), "speccraft-cache-"));
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(root, ".spec"));
    await writeFile(join(root, "src", "a.js"), "export function alpha() {\n  return 1;\n}\n");
    await writeFile(join(root, "src", "b.js"), "import { alpha } from \"./a.js\";\nexport function beta() {\n  return alpha();\n}\n");
    await writeFile(join(root, "src", "c.js"), SECRET_LINE);
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function spyRegistry() {
  const real = createDefaultParserRegistry();
  const calls = [];
  return { calls, parse(file) { calls.push(file.path); return real.parse(file); } };
}

// One full cycle as sync runs it: scan, parse through the caching registry, build the next cache.
async function runOnce(root, options = {}) {
  const spy = spyRegistry();
  const reads = [];
  const result = await incrementalScan(root, {
    ...options, read: async (absolute) => { reads.push(absolute); return readFile(absolute, "utf8"); }
  });
  const registry = createCachingRegistry(spy, result.entries);
  const graph = buildCodeGraph(result.scan, { parserRegistry: registry });
  return { ...result, graph, parses: spy.calls, reads, next: result.toCache() };
}

// ---------- T003 load and save ----------

test("round-trips a cache", () => withRepo(async (root) => {
  const { next } = await runOnce(root);
  await saveScanCache(join(root, ".spec"), next);
  assert.deepEqual(await loadScanCache(join(root, ".spec")), JSON.parse(stableStringify(next)));
}));

test("missing file returns null", () => withRepo(async (root) => {
  assert.equal(await loadScanCache(join(root, ".spec")), null);
}));

test("corrupt JSON returns null", () => withRepo(async (root) => {
  await mkdir(join(root, ".spec", ".cache"));
  await writeFile(join(root, ".spec", ".cache", "scan.json"), "{ not json");
  assert.equal(await loadScanCache(join(root, ".spec")), null);
}));

test("other schemaVersion returns null", () => withRepo(async (root) => {
  const { next } = await runOnce(root);
  await saveScanCache(join(root, ".spec"), { ...next, schemaVersion: SCAN_CACHE_VERSION + 1 });
  assert.equal(await loadScanCache(join(root, ".spec")), null);
}));

test("cache has no file content", () => withRepo(async (root) => {
  const { next } = await runOnce(root);
  await saveScanCache(join(root, ".spec"), next);
  const text = await readFile(join(root, ".spec", ".cache", "scan.json"), "utf8");
  assert.doesNotMatch(text, /do-not-store-this-text/);
  assert.doesNotMatch(text, /return alpha\(\)/);
  assert.equal(next.parserVersion, PARSER_VERSION);
  assert.deepEqual(Object.keys(next.files).sort(), ["src/a.js", "src/b.js", "src/c.js"]);
}));

// ---------- T004 incremental scan ----------

test("first run parses every file", () => withRepo(async (root) => {
  const first = await runOnce(root);
  assert.deepEqual(first.parses.sort(), ["src/a.js", "src/b.js", "src/c.js"]);
  assert.deepEqual(first.reparse, ["src/a.js", "src/b.js", "src/c.js"]);
  assert.deepEqual(first.drift.added.sort(), ["src/a.js", "src/b.js", "src/c.js"]);
}));

test("unchanged tree reads no file and parses none", () => withRepo(async (root) => {
  const first = await runOnce(root);
  const second = await runOnce(root, { cache: first.next });
  assert.deepEqual(second.reads, []);
  assert.deepEqual(second.parses, []);
  assert.equal(second.drift.drifted, false);
  assert.deepEqual(second.next, first.next);
}));

test("touched file with same content is hashed, not parsed", () => withRepo(async (root) => {
  const first = await runOnce(root);
  const later = new Date(Date.now() + 60_000);
  await utimes(join(root, "src", "a.js"), later, later);
  const second = await runOnce(root, { cache: first.next });
  assert.equal(second.reads.length, 1);
  assert.deepEqual(second.parses, []);
  assert.equal(second.drift.drifted, false);
  assert.notEqual(second.next.files["src/a.js"].mtimeMs, first.next.files["src/a.js"].mtimeMs);
}));

test("edited file is parsed once", () => withRepo(async (root) => {
  const first = await runOnce(root);
  await writeFile(join(root, "src", "a.js"), "export function alpha() {\n  return 2;\n}\nexport function gamma() {}\n");
  const second = await runOnce(root, { cache: first.next });
  assert.deepEqual(second.parses, ["src/a.js"]);
  assert.deepEqual(second.drift.changed, ["src/a.js"]);
  assert.ok(second.graph.nodes.some((node) => node.id === "src/a.js#gamma"));
}));

test("deleted file is reported removed", () => withRepo(async (root) => {
  const first = await runOnce(root);
  await unlink(join(root, "src", "c.js"));
  const second = await runOnce(root, { cache: first.next });
  assert.deepEqual(second.drift.removed, ["src/c.js"]);
  assert.deepEqual(second.parses, []);
  assert.equal("src/c.js" in second.next.files, false);
}));

test("renamed file is removed plus added", () => withRepo(async (root) => {
  const first = await runOnce(root);
  await rename(join(root, "src", "c.js"), join(root, "src", "d.js"));
  const second = await runOnce(root, { cache: first.next });
  assert.deepEqual(second.drift.removed, ["src/c.js"]);
  assert.deepEqual(second.drift.added, ["src/d.js"]);
}));

test("settings change invalidates the cache", () => withRepo(async (root) => {
  const first = await runOnce(root);
  const second = await runOnce(root, { cache: first.next, settings: { maxFileBytes: 100000 } });
  assert.equal(second.parses.length, 3);
  assert.equal(second.drift.drifted, false);
}));

test("parserVersion change invalidates the cache", () => withRepo(async (root) => {
  const first = await runOnce(root);
  const second = await runOnce(root, { cache: { ...first.next, parserVersion: "0" } });
  assert.equal(second.parses.length, 3);
}));

test("full true ignores the cache", () => withRepo(async (root) => {
  const first = await runOnce(root);
  const second = await runOnce(root, { cache: first.next, full: true });
  assert.equal(second.parses.length, 3);
  assert.equal(second.reads.length, 3);
}));

test("revision equals scanRepository revision for the same tree", () => withRepo(async (root) => {
  const first = await runOnce(root);
  await writeFile(join(root, "src", "b.js"), "export const beta = 2;\n");
  const second = await runOnce(root, { cache: first.next });
  assert.equal(first.scan.revision, first.next.revision);
  assert.equal(second.scan.revision, (await scanRepository(root)).revision);
}));

test("paths limits the rescan and keeps other entries", () => withRepo(async (root) => {
  const first = await runOnce(root);
  await writeFile(join(root, "src", "a.js"), "export function alpha() {\n  return 3;\n}\n");
  await writeFile(join(root, "src", "b.js"), "export const beta = 3;\n");
  const second = await runOnce(root, { cache: first.next, paths: ["src/a.js"] });
  assert.deepEqual(second.parses, ["src/a.js"]);
  assert.deepEqual(second.next.files["src/b.js"], first.next.files["src/b.js"]);
  assert.deepEqual(second.scan.files.map((file) => file.path), ["src/a.js", "src/b.js", "src/c.js"]);
}));

// ---------- spec 029 T001 recheck-only scan ----------

test("only with no paths reads no file and keeps the cache", () => withRepo(async (root) => {
  const first = await runOnce(root);
  // Edited on disk but not named in paths: an only-scan must not notice it (D-59).
  await writeFile(join(root, "src", "b.js"), "export const beta = 4;\n");
  const second = await runOnce(root, { cache: first.next, only: true });
  assert.deepEqual(second.reads, []);
  assert.deepEqual(second.parses, []);
  assert.equal(second.usedCache, true);
  assert.equal(second.scan.revision, first.scan.revision);
  assert.equal(second.drift.drifted, false);
  assert.equal(stableStringify(second.next), stableStringify(first.next));
}));

test("only rechecks a changed file and reports drift", () => withRepo(async (root) => {
  const first = await runOnce(root);
  await writeFile(join(root, "src", "a.js"), "export function alpha() {\n  return 5;\n}\n");
  await writeFile(join(root, "src", "b.js"), "export const beta = 5;\n");
  const second = await runOnce(root, { cache: first.next, only: true, paths: ["src/a.js"] });
  assert.deepEqual(second.reads, [join(root, "src", "a.js")]);
  assert.deepEqual(second.parses, ["src/a.js"]);
  assert.deepEqual(second.drift.changed, ["src/a.js"]);
  assert.deepEqual(second.next.files["src/b.js"], first.next.files["src/b.js"]);
  assert.deepEqual(second.scan.files.map((file) => file.path), ["src/a.js", "src/b.js", "src/c.js"]);
}));

test("only without a usable cache walks everything", () => withRepo(async (root) => {
  const result = await runOnce(root, { cache: null, only: true });
  assert.equal(result.usedCache, false);
  assert.deepEqual(result.parses, ["src/a.js", "src/b.js", "src/c.js"]);
  assert.equal(result.scan.revision, (await scanRepository(root)).revision);
  const stale = await runOnce(root, { cache: { ...result.next, parserVersion: PARSER_VERSION + 1 }, only: true });
  assert.equal(stale.usedCache, false);
  assert.equal(stale.parses.length, 3);
}));

// ---------- spec 029 T002 cache kept in memory ----------

test("loadScanCache returns the kept cache until the file changes", () => withRepo(async (root) => {
  const specDir = join(root, ".spec");
  const { next } = await runOnce(root);
  await saveScanCache(specDir, next);
  const first = await loadScanCache(specDir);
  assert.equal(await loadScanCache(specDir), first);
  assert.ok(Object.isFrozen(first.files["src/a.js"].parsed));
  await saveScanCache(specDir, { ...next, revision: `${next.revision}-changed` });
  const second = await loadScanCache(specDir);
  assert.notEqual(second, first);
  assert.equal(second.revision, `${next.revision}-changed`);
  await rm(join(specDir, ".cache"), { recursive: true });
  assert.equal(await loadScanCache(specDir), null);
}));

// ---------- T005 caching registry ----------

test("returns cached parse for unchanged hash", () => {
  const parsed = { symbols: [], imports: [], exports: [], calls: [], routes: [], tests: [], diagnostics: [] };
  const spy = spyRegistry();
  const registry = createCachingRegistry(spy, { "a.js": { hash: "h1", parsed } });
  assert.equal(registry.parse({ path: "a.js", hash: "h1", language: "javascript" }), parsed);
  assert.deepEqual(spy.calls, []);
});

test("calls real registry for changed hash", () => {
  const parsed = { symbols: [], imports: [], exports: [], calls: [], routes: [], tests: [], diagnostics: [] };
  const spy = spyRegistry();
  const entries = { "a.js": { hash: "h1", parsed } };
  const registry = createCachingRegistry(spy, entries);
  const result = registry.parse({ path: "a.js", hash: "h2", language: "javascript", content: "export function a() {}\n" });
  assert.deepEqual(spy.calls, ["a.js"]);
  assert.equal(result.symbols[0].name, "a");
});

test("buildCodeGraph output is equal with and without cache", () => withRepo(async (root) => {
  const first = await runOnce(root);
  const second = await runOnce(root, { cache: JSON.parse(stableStringify(first.next)) });
  const direct = buildCodeGraph(await scanRepository(root));
  assert.equal(stableStringify(second.graph), stableStringify(direct));
  assert.equal(stableStringify(first.graph), stableStringify(direct));
}));

// ---------- T006 incremental sync through the service ----------

async function withFixtureService(fn) {
  const { copyFixture, FIXED_CLOCK, HUMAN } = await import("./helpers/spec-fixture.js");
  const { createSpecService } = await import("../src/spec-service.js");
  const { dir, cleanup } = await copyFixture();
  const spy = spyRegistry();
  try {
    return await fn({
      dir, spy, service: createSpecService({ root: dir, actor: HUMAN, clock: FIXED_CLOCK, parserRegistry: spy }),
      fresh: () => createSpecService({ root: dir, actor: HUMAN, clock: FIXED_CLOCK })
    });
  } finally {
    await cleanup();
  }
}

const SOURCES = ["src/membership.js", "src/routes.js", "src/transactions.js", "test/membership.test.js"];
const readCacheFile = async (dir, name) => JSON.parse(await readFile(join(dir, ".spec", ".cache", name), "utf8"));
const touchMembership = (dir) => readFile(join(dir, "src", "membership.js"), "utf8")
  .then((text) => writeFile(join(dir, "src", "membership.js"), `${text}// edited\n`));

test("second sync on unchanged fixture parses zero files", () => withFixtureService(async ({ dir, spy, service }) => {
  await service.sync();
  assert.deepEqual([...spy.calls].sort(), SOURCES);
  spy.calls.length = 0;
  await service.sync();
  assert.deepEqual(spy.calls, []);
  assert.deepEqual(Object.keys((await readCacheFile(dir, "scan.json")).files).sort(), SOURCES);
}));

test("sync after one edit parses one file", () => withFixtureService(async ({ dir, spy, service }) => {
  await service.sync();
  spy.calls.length = 0;
  await touchMembership(dir);
  await service.sync();
  assert.deepEqual(spy.calls, ["src/membership.js"]);
}));

test("sync paths limits the rescan and keeps other entries", () => withFixtureService(async ({ dir, spy, service }) => {
  await service.sync();
  const before = await readCacheFile(dir, "scan.json");
  spy.calls.length = 0;
  await touchMembership(dir);
  await writeFile(join(dir, "src", "routes.js"), `${await readFile(join(dir, "src", "routes.js"), "utf8")}// edited\n`);
  await service.sync({ paths: ["src/membership.js"] });
  assert.deepEqual(spy.calls, ["src/membership.js"]);
  const after = await readCacheFile(dir, "scan.json");
  assert.deepEqual(after.files["src/routes.js"], before.files["src/routes.js"]);
  assert.notEqual(after.files["src/membership.js"].hash, before.files["src/membership.js"].hash);
}));

test("sync full parses every file", () => withFixtureService(async ({ spy, service }) => {
  await service.sync();
  spy.calls.length = 0;
  await service.sync({ full: true });
  assert.deepEqual([...spy.calls].sort(), SOURCES);
}));

test("sync result equals full-scan result after an edit", () => withFixtureService(async ({ dir, service, fresh }) => {
  await service.sync();
  await touchMembership(dir);
  const { generatedAt: _a, ...incremental } = (await service.sync()).result;
  const stored = await readCacheFile(dir, "verification.json");
  const { generatedAt: _b, ...full } = (await fresh().sync({ full: true })).result;
  assert.equal(stableStringify(incremental), stableStringify(full));
  assert.equal(stableStringify(stored.summary), stableStringify(full.summary));
}));

test("maxFiles setting truncates and adds diagnostic", () => withFixtureService(async ({ dir, service }) => {
  const projectFile = join(dir, ".spec", "project.json");
  const project = JSON.parse(await readFile(projectFile, "utf8"));
  project.settings.scan.maxFiles = 3;
  await writeFile(projectFile, `${JSON.stringify(project, null, 2)}\n`);
  const { result } = await service.sync();
  assert.equal(result.scan.truncated, true);
  assert.equal(result.scan.files, 3);
  assert.ok(result.diagnostics.some((entry) => entry.code === "scan-truncated" && entry.maxFiles === 3));
}));

test("sync dryRun writes neither cache", () => withFixtureService(async ({ dir, service }) => {
  const response = await service.sync({}, { dryRun: true });
  assert.equal(response.writes.some((write) => write.path === ".spec/.cache/scan.json"), false);
  await assert.rejects(readFile(join(dir, ".spec", ".cache", "scan.json")), { code: "ENOENT" });
  await assert.rejects(readFile(join(dir, ".spec", ".cache", "verification.json")), { code: "ENOENT" });
}));
