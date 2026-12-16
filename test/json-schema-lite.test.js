import test from "node:test";
import assert from "node:assert/strict";
import { validateAgainstSchema } from "../src/json-schema-lite.js";

const schema = {
  type: "object",
  properties: {
    id: { type: "string", pattern: "^[A-Z]+-[0-9]{4,}$" },
    kind: { type: "string", enum: ["code", "doc"] },
    name: { type: "string", minLength: 2, maxLength: 4 },
    limit: { type: "integer", minimum: 1, maximum: 10 },
    paths: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 2 }
  },
  required: ["id"],
  additionalProperties: false
};

test("accepts a valid object", () => {
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", kind: "doc", name: "ab", limit: 3, paths: ["a"] }), []);
});

test("reports missing required property", () => {
  assert.deepEqual(validateAgainstSchema(schema, {}), ["/id: is required"]);
});

test("rejects unknown property when additionalProperties is false", () => {
  const errors = validateAgainstSchema(schema, { id: "REQ-0001", extra: 1 });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^\/extra: /);
});

test("checks pattern, enum, minLength, maxLength, minimum, maximum, maxItems", () => {
  assert.deepEqual(validateAgainstSchema(schema, { id: "req-1" }), ["/id: does not match pattern ^[A-Z]+-[0-9]{4,}$"]);
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", kind: "test" }), ["/kind: must be one of code, doc"]);
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", name: "a" }), ["/name: must have at least 2 characters"]);
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", name: "abcde" }), ["/name: must have at most 4 characters"]);
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", limit: 0 }), ["/limit: must be at least 1"]);
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", limit: 11 }), ["/limit: must be at most 10"]);
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", paths: ["a", "b", "c"] }), ["/paths: must have at most 2 items"]);
});

test("checks integer vs number", () => {
  assert.deepEqual(validateAgainstSchema({ type: "integer" }, 1.5), ["/: must be an integer"]);
  assert.deepEqual(validateAgainstSchema({ type: "number" }, 1.5), []);
  assert.deepEqual(validateAgainstSchema({ type: "number" }, Number.NaN), ["/: must be a number"]);
});

test("validates array items with pointer index", () => {
  assert.deepEqual(validateAgainstSchema(schema, { id: "REQ-0001", paths: ["a", ""] }), ["/paths/1: must have at least 1 characters"]);
});

test("rejects a non-object root and nested wrong types", () => {
  assert.deepEqual(validateAgainstSchema(schema, []), ["/: must be an object"]);
  assert.deepEqual(validateAgainstSchema(schema, { id: 7 }), ["/id: must be a string"]);
});
