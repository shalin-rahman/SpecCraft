import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { after, before } from "node:test";
import { generateFixture } from "../benchmarks/generate-fixture.js";
import { createDefaultParserRegistry } from "../src/parser-adapter.js";
import { createSpecService } from "../src/spec-service.js";

let base;
let first;

before(async () => {
  base = await mkdtemp(join(tmpdir(), "speccraft-fixture-"));
  first = await generateFixture({ files: 40, out: join(base, "first") });
});
after(() => rm(base, { recursive: true, force: true }));

async function contents(root) {
  const result = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    result[relative(root, path).replaceAll("\\", "/")] = await readFile(path, "utf8");
  }
  return result;
}

const sourcePaths = (files) => Object.keys(files).filter((path) => path.startsWith("src/"));

test("same seed gives identical file contents", async () => {
  const again = await generateFixture({ files: 40, out: join(base, "again") });
  assert.deepEqual(await contents(again.root), await contents(first.root));
});

test("different seed gives different contents", async () => {
  const other = await generateFixture({ files: 40, seed: 7, out: join(base, "other") });
  assert.notDeepEqual(await contents(other.root), await contents(first.root));
});

test("file mix is 70 20 10 within one file", async () => {
  const paths = sourcePaths(await contents(first.root));
  assert.equal(paths.length, 40);
  for (const [extension, expected] of [[".js", 28], [".ts", 8], [".py", 4]]) {
    const count = paths.filter((path) => path.endsWith(extension)).length;
    assert.ok(Math.abs(count - expected) <= 1, `${extension}: ${count}`);
  }
});

test("every 5th source file has a test file", async () => {
  const tests = Object.entries(await contents(first.root)).filter(([path]) => path.startsWith("test/"));
  assert.equal(tests.length, 8);
  for (const [path, content] of tests) {
    const index = Number(path.match(/file(\d+)/)[1]);
    assert.equal(index % 5, 4);
    assert.match(content, new RegExp(`file${index}\\b`));
  }
});

test("generated store has files/20 approved requirements", async () => {
  const service = createSpecService({ root: first.root, actor: { id: "reader", kind: "human" } });
  const { items } = await service.listItems({ type: "requirement" });
  assert.deepEqual(items.map((item) => item.status), ["approved", "approved"]);
  for (const item of items) {
    const { links } = await service.listLinks({ from: item.id });
    assert.ok(links.length >= 1 && links.length <= 3);
    assert.ok(links.every((link) => link.status === "approved"));
  }
});

test("generated sources parse and register routes", async () => {
  const registry = createDefaultParserRegistry();
  const files = await contents(first.root);
  let routes = 0;
  for (const path of sourcePaths(files)) {
    const language = path.endsWith(".py") ? "python" : path.endsWith(".ts") ? "typescript" : "javascript";
    const parsed = registry.parse({ path, language, content: files[path] });
    assert.deepEqual(parsed.diagnostics.filter((item) => item.severity === "error"), []);
    assert.ok(parsed.symbols.length >= 2, path);
    routes += parsed.routes.length;
  }
  assert.equal(routes, 3);
});

test("refuses to overwrite a folder it did not generate", async () => {
  const out = await mkdtemp(join(base, "mine-"));
  await writeFile(join(out, "keep.txt"), "keep");
  await assert.rejects(generateFixture({ files: 40, out }), /Refusing to overwrite/);
  assert.equal(await readFile(join(out, "keep.txt"), "utf8"), "keep");
});
