import test from "node:test";
import assert from "node:assert/strict";
import { SpecError } from "../src/spec-errors.js";
import { parseStoredJson, stableStringify, stableStringifyCompact } from "../src/stable-json.js";

test("compact form sorts keys without whitespace", () => {
  assert.equal(stableStringifyCompact({ b: [2, { d: 1, c: undefined }], a: "x" }), '{"a":"x","b":[2,{"d":1}]}');
  assert.deepEqual(JSON.parse(stableStringifyCompact({ z: 1, y: { x: null } })), JSON.parse(stableStringify({ z: 1, y: { x: null } })));
});

test("sorts keys recursively", () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: 3 } }), '{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n');
});

test("keeps array order", () => {
  assert.equal(stableStringify([3, 1, 2]), "[\n  3,\n  1,\n  2\n]\n");
});

test("same bytes for different insertion order", () => {
  const first = { id: "REQ-0001", tags: ["a"], nested: { z: 1, y: [{ b: 1, a: 2 }] } };
  const second = { nested: { y: [{ a: 2, b: 1 }], z: 1 }, tags: ["a"], id: "REQ-0001" };
  assert.equal(stableStringify(first), stableStringify(second));
});

test("rejects non-finite", () => {
  assert.throws(() => stableStringify({ a: NaN }), TypeError);
  assert.throws(() => stableStringify({ a: Infinity }), TypeError);
  assert.throws(() => stableStringify({ a: 1n }), TypeError);
  const cycle = {};
  cycle.self = cycle;
  assert.throws(() => stableStringify(cycle), TypeError);
});

test("drops undefined object values", () => {
  assert.equal(stableStringify({ a: undefined, b: 1 }), '{\n  "b": 1\n}\n');
});

test("parse strips BOM and CRLF", () => {
  assert.deepEqual(parseStoredJson("﻿{\r\n\"a\":1\r\n}", "x.json"), { a: 1 });
});

test("parse error is STORE_CORRUPT", () => {
  const path = ".spec/items/requirement/REQ-0001.json";
  assert.throws(() => parseStoredJson("{", path), (error) => {
    assert.ok(error instanceof SpecError);
    assert.equal(error.code, "STORE_CORRUPT");
    assert.equal(error.details.path, path);
    return true;
  });
});
