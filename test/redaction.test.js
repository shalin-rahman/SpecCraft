import test from "node:test";
import assert from "node:assert/strict";
import { REDACTED, SECRET_LITERAL_PATTERN, redactSecrets } from "../src/redaction.js";

test("redacts AWS key", () => {
  assert.equal(redactSecrets("id AKIAABCDEFGHIJKLMNOP end", { env: {} }), "id [REDACTED] end");
});

test("redacts every match", () => {
  const token = `ghp_${"a".repeat(24)}`;
  const result = redactSecrets(`one ${token} two ${token}`, { env: {} });
  assert.equal(result.split(REDACTED).length - 1, 2);
  assert.ok(!result.includes("ghp_"));
});

test("redacts private key header", () => {
  assert.equal(redactSecrets("-----BEGIN RSA PRIVATE KEY-----", { env: {} }), "[REDACTED]");
});

test("redacts env secret values", () => {
  assert.equal(redactSecrets("pw is hunter2hunter2", { env: { DB_PASSWORD: "hunter2hunter2" } }), "pw is [REDACTED]");
});

test("ignores short env values", () => {
  assert.equal(redactSecrets("abc value", { env: { API_KEY: "abc" } }), "abc value");
});

test("ignores non-secret env names", () => {
  assert.equal(redactSecrets("at /home/someone", { env: { HOME: "/home/someone" } }), "at /home/someone");
});

test("non-string passes through", () => {
  assert.equal(redactSecrets(null), null);
});

test("pattern unchanged", () => {
  assert.equal(SECRET_LITERAL_PATTERN.flags, "i");
});
