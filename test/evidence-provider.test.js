// Spec 013 T005: CodeEvidenceProvider port and BabelEvidenceProvider.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BabelEvidenceProvider, CodeEvidenceProvider, lineRangeHash } from "../src/evidence-provider.js";
import { createSpecService } from "../src/spec-service.js";
import { FIXED_CLOCK, FIXTURE_ROOT, HUMAN, copyFixture } from "./helpers/spec-fixture.js";

async function repo(files) {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-evidence-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

async function scanFiles(files, options) {
  const { dir, cleanup } = await repo(files);
  try {
    return await new BabelEvidenceProvider({ root: dir }).scan(options);
  } finally {
    await cleanup();
  }
}

test("port throws", async () => {
  await assert.rejects(() => new CodeEvidenceProvider().scan(), { message: "not implemented" });
});

test("fixture facts", async () => {
  const facts = await new BabelEvidenceProvider({ root: FIXTURE_ROOT }).scan();
  assert.equal(facts.routes.length, 3);
  const functions = ["requestClosure", "closeMembership", "reopenMembership", "createTransaction"];
  for (const name of functions) {
    const symbol = facts.symbols.find((entry) => entry.name === name);
    assert.ok(symbol, name);
    assert.equal(symbol.exported, true, name);
    assert.equal(symbol.isTest, false, name);
    assert.equal(typeof symbol.endLine, "number", name);
  }
  const close = facts.symbols.find((entry) => entry.name === "closeMembership");
  assert.deepEqual([close.line, close.endLine], [8, 11]);
  assert.equal(facts.tests.length, 1);
  assert.deepEqual(
    { file: facts.tests[0].file, line: facts.tests[0].line, endLine: facts.tests[0].endLine },
    { file: "test/membership.test.js", line: 5, endLine: 12 }
  );
});

test("exported flag", async () => {
  const facts = await scanFiles({
    "src/a.js": "function a(){}\nexport function b(){}\nexport default function c(){}\nexport class K { m(){} }\n"
  });
  const exported = (name) => facts.symbols.find((entry) => entry.name === name).exported;
  assert.deepEqual([exported("a"), exported("b"), exported("c"), exported("K.m")], [false, true, true, true]);
});

test("python exported", async () => {
  const facts = await scanFiles({
    "src/a.py": "def run():\n    pass\n\ndef _hide():\n    pass\n\nclass Job:\n    def go(self):\n        pass\n"
  });
  const exported = (name) => facts.symbols.find((entry) => entry.name === name).exported;
  assert.deepEqual([exported("run"), exported("_hide"), exported("go")], [true, false, false]);
});

test("paths filter", async () => {
  const facts = await new BabelEvidenceProvider({ root: FIXTURE_ROOT }).scan({ paths: ["src/routes.js"] });
  assert.equal(facts.routes.length, 3);
  assert.ok(facts.routes.every((route) => route.file === "src/routes.js"));
  assert.deepEqual(facts.symbols, []);
  assert.deepEqual(facts.tests, []);
  const full = await new BabelEvidenceProvider({ root: FIXTURE_ROOT }).scan();
  assert.equal(facts.scan.files.length, full.scan.files.length);
  assert.deepEqual(facts.codeGraph, full.codeGraph);
});

test("folder prefix", async () => {
  const facts = await scanFiles({
    "src/routes.js": 'app.get("/a", h);\n',
    "srcx/a.js": 'app.get("/b", h);\n'
  }, { paths: ["src"] });
  assert.deepEqual(facts.routes.map((route) => route.file), ["src/routes.js"]);
});

test("parse failure kept", async () => {
  const good = { "src/good.js": "export function ok() {}\n" };
  const clean = await scanFiles(good);
  const facts = await scanFiles({ ...good, "src/bad.js": "export function (\n" });
  const failure = facts.diagnostics.find((entry) => entry.file === "src/bad.js");
  assert.equal(failure?.code, "PARSE_ERROR");
  assert.ok(!facts.symbols.some((entry) => entry.file === "src/bad.js"));
  assert.deepEqual(facts.symbols, clean.symbols);
});

test("order is stable", async () => {
  const provider = new BabelEvidenceProvider({ root: FIXTURE_ROOT });
  const first = await provider.scan();
  const second = await provider.scan();
  assert.deepEqual(
    { symbols: first.symbols, routes: first.routes, tests: first.tests },
    { symbols: second.symbols, routes: second.routes, tests: second.tests }
  );
});

test("does not execute code", async () => {
  const facts = await scanFiles({ "src/boom.js": 'throw new Error("ran");\nexport function later() {}\n' });
  assert.ok(facts.symbols.some((entry) => entry.name === "later"));
});

// ---------- spec 013 T015: hashes and guard facts (data model §2) ----------

const SHA = /^sha256:[0-9a-f]{64}$/;

test("hash matches captureEvidence", async () => {
  const { dir, cleanup } = await copyFixture();
  try {
    const facts = await new BabelEvidenceProvider({ root: dir }).scan();
    const symbol = facts.symbols.find((entry) => entry.name === "reopenMembership");
    const service = createSpecService({ root: dir, clock: FIXED_CLOCK, actor: HUMAN });
    const { result } = await service.addEvidence({ kind: "code", locator: { path: "src/membership.js", startLine: 13, endLine: 16 } });
    assert.match(symbol.contentHash, SHA);
    assert.equal(symbol.contentHash, result.item.contentHash);
  } finally {
    await cleanup();
  }
});

test("hash ignores CRLF and trailing newline", () => {
  assert.equal(lineRangeHash("a\r\nb\r\n", 1, 2), lineRangeHash("a\nb", 1, 2));
});

test("guard facts", async () => {
  const facts = await new BabelEvidenceProvider({ root: FIXTURE_ROOT }).scan();
  assert.equal(facts.guards.length, 5);
  for (const guard of facts.guards) {
    assert.deepEqual([guard.exported, guard.isTest], [true, false], guard.id);
    assert.match(guard.contentHash, SHA);
  }
  for (const fact of [...facts.symbols, ...facts.routes, ...facts.tests]) assert.match(fact.contentHash, SHA, fact.id);
});

test("guard exported flag", async () => {
  const facts = await scanFiles({
    "src/a.js": "function h(x) {\n  if (x) throw new Error();\n}\n",
    "test/a.test.js": "export function t(x) {\n  if (x) throw new Error();\n}\n"
  });
  const guard = (file) => facts.guards.find((entry) => entry.file === file);
  assert.equal(guard("src/a.js").exported, false);
  assert.equal(guard("test/a.test.js").isTest, true);
});

test("paths filter guards", async () => {
  const facts = await new BabelEvidenceProvider({ root: FIXTURE_ROOT }).scan({ paths: ["src/transactions.js"] });
  assert.deepEqual(facts.guards.map((guard) => [guard.symbol, guard.line]), [["createTransaction", 4], ["createTransaction", 5]]);
});
