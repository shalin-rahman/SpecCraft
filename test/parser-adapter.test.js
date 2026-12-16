import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultParserRegistry } from "../src/parser-adapter.js";

test("parses JavaScript and TypeScript into conservative normalized observations", () => {
  const registry = createDefaultParserRegistry();
  const javascript = registry.parse({
    path: "src/membership.js",
    language: "javascript",
    content: [
      'import { Router } from "./router.js";',
      "export class Member { close() {} }",
      "export function closeMembership() { return true; }",
      'router.get("/members", closeMembership);',
      'test("closes a member", () => {});'
    ].join("\n")
  });

  assert.deepEqual(javascript.symbols.map(({ name, kind }) => [name, kind]), [
    ["Member", "class"],
    ["Member.close", "method"],
    ["closeMembership", "function"]
  ]);
  assert.deepEqual(javascript.imports.map(({ source }) => source), ["./router.js"]);
  assert.equal(javascript.symbols.find(({ name }) => name === "closeMembership").exported, true);
  assert.equal(javascript.routes[0].method, "GET");
  assert.equal(javascript.routes[0].path, "/members");
  assert.equal(javascript.tests[0].name, "closes a member");
  assert.deepEqual(javascript.diagnostics, []);

  const typescript = registry.parse({
    path: "src/membership.ts",
    language: "typescript",
    content: "export function closeMembership(member: Member): boolean { return true; }"
  });
  assert.equal(typescript.symbols[0].name, "closeMembership");
  assert.deepEqual(typescript.diagnostics, []);
});

test("labels lexical Python extraction and unsupported languages explicitly", () => {
  const registry = createDefaultParserRegistry();
  const python = registry.parse({
    path: "service.py",
    language: "python",
    content: "class Member:\n    def close_membership(self):\n        pass\n"
  });
  assert.deepEqual(python.symbols.map(({ name }) => name), ["Member", "close_membership"]);
  assert.equal(python.diagnostics[0].code, "LEXICAL_PYTHON_EXTRACTION");

  const unsupported = registry.parse({ language: "rust" });
  assert.equal(unsupported.diagnostics[0].code, "UNSUPPORTED_LANGUAGE");
  assert.equal(unsupported.symbols.length, 0);
});

test("gives repeated Python declarations stable, line-qualified identities", () => {
  const registry = createDefaultParserRegistry();
  const file = {
    path: "service.py",
    language: "python",
    content: "def run():\n    pass\n\nclass Worker:\n    def run(self):\n        pass\n\ndef run():\n    pass\n"
  };
  const first = registry.parse(file);
  const second = registry.parse(file);
  assert.deepEqual(first.symbols.map((symbol) => symbol.id), [
    "service.py#run@1", "service.py#Worker@4", "service.py#run@5", "service.py#run@8"
  ]);
  assert.equal(new Set(first.symbols.map((symbol) => symbol.id)).size, first.symbols.length);
  assert.deepEqual(second.symbols.map((symbol) => symbol.id), first.symbols.map((symbol) => symbol.id));
  assert.deepEqual(first.symbols.map((symbol) => symbol.line), [1, 4, 5, 8]);
});

// ---------- spec 013 T001-T003: endLine, route tables, handler ----------

const parseJs = (content, path = "src/a.js") => createDefaultParserRegistry().parse({ path, language: "javascript", content });
const parsePy = (content, path = "src/a.py") => createDefaultParserRegistry().parse({ path, language: "python", content });

test("symbol endLine", () => {
  const symbol = parseJs("export function a() {\n  return 1;\n}").symbols.find(({ name }) => name === "a");
  assert.equal(symbol.line, 1);
  assert.equal(symbol.endLine, 3);
});

test("test endLine", () => {
  const [entry] = parseJs('test("x", () => {\n  ok();\n});').tests;
  assert.equal(entry.name, "x");
  assert.equal(entry.line, 1);
  assert.equal(entry.endLine, 3);
});

test("call route keeps id", () => {
  const [route] = parseJs('app.post("/a", h)').routes;
  assert.equal(route.id, "src/a.js#POST /a");
  assert.equal(route.handler, null);
  assert.equal(route.endLine, 1);
});

test("python endLine by indent", () => {
  const symbols = parsePy("def a():\n    x = 1\n\n    return x\n\ndef b():\n    pass\n").symbols;
  assert.deepEqual(symbols.map(({ name, line, endLine }) => [name, line, endLine]), [["a", 1, 4], ["b", 6, 7]]);
});

test("python method endLine", () => {
  const symbols = parsePy("class K:\n    def one(self):\n        return 1\n\n    def two(self):\n        return 2\n").symbols;
  assert.deepEqual(symbols.map(({ name, line, endLine }) => [name, line, endLine]), [["K", 1, 6], ["one", 2, 3], ["two", 5, 6]]);
});

test("route table entry", () => {
  const routes = parseJs('export const routes = [\n  { method: "post", path: "/m/:id", handler: closeIt },\n];').routes;
  assert.equal(routes.length, 1);
  assert.deepEqual(
    { id: routes[0].id, method: routes[0].method, handler: routes[0].handler, line: routes[0].line },
    { id: "src/a.js#POST /m/:id", method: "POST", handler: "closeIt", line: 2 }
  );
});

test("table without string path", () => {
  assert.deepEqual(parseJs('const r = [{ method: "GET", path: base + "/x" }];').routes, []);
});

test("table with unknown verb", () => {
  assert.deepEqual(parseJs('const r = [{ method: "FETCH", path: "/x" }];').routes, []);
});

test("handler not identifier", () => {
  const [route] = parseJs('const r = [{ method: "GET", path: "/x", handler: () => 1 }];').routes;
  assert.equal(route.handler, null);
});

test("fixture routes file", async () => {
  const { readFile } = await import("node:fs/promises");
  const content = await readFile(new URL("./fixtures/membership-app/src/routes.js", import.meta.url), "utf8");
  const routes = parseJs(content, "src/routes.js").routes;
  assert.deepEqual(routes.map(({ line, handler }) => [line, handler]), [
    [5, "closeMembership"], [6, "reopenMembership"], [7, "createTransaction"]
  ]);
});
