// Spec 015 T002: the shared token estimate.
import test from "node:test";
import assert from "node:assert/strict";
import { estimateTokens } from "../src/token-estimate.js";

test("estimates 0 for empty and 1 for 1-4 chars", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("a"), 1);
  assert.equal(estimateTokens("abcd"), 1);
});

test("estimates 2 for 5 chars", () => {
  assert.equal(estimateTokens("abcde"), 2);
});

test("counts characters not bytes for non-ASCII text", () => {
  // Four UTF-16 code units, twelve UTF-8 bytes.
  assert.equal(estimateTokens("ééé€"), 1);
});
