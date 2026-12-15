import test from "node:test";
import assert from "node:assert/strict";
import { ERROR_CODES, FINDINGS_EXIT_CODE, SpecError, isSpecError, toErrorEnvelope } from "../src/spec-errors.js";

test("every code has http and exit", () => {
  for (const [code, { http, exit }] of Object.entries(ERROR_CODES)) {
    const error = new SpecError(code, "m");
    assert.equal(error.httpStatus, http, code);
    assert.equal(error.exitCode, exit, code);
    assert.equal(error.code, code);
    assert.equal(error.name, "SpecError");
    assert.ok(isSpecError(error));
  }
  assert.equal(FINDINGS_EXIT_CODE, 10);
});

test("unknown code throws", () => {
  assert.throws(() => new SpecError("NOPE", "m"), TypeError);
});

test("envelope hides internals", () => {
  assert.deepEqual(toErrorEnvelope(new Error("secret path C:\\x")), {
    error: { code: "INTERNAL", message: "Internal error", details: {} }
  });
});

test("envelope keeps details", () => {
  assert.deepEqual(toErrorEnvelope(new SpecError("NOT_FOUND", "No REQ-0009", { id: "REQ-0009" })), {
    error: { code: "NOT_FOUND", message: "No REQ-0009", details: { id: "REQ-0009" } }
  });
});
