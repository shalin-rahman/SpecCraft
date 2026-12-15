import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createToken, findActorByToken, hashToken, listTokens, revokeToken } from "../src/actor-tokens.js";
import { FIXED_CLOCK, HUMAN, auditCount, copyFixture, writeAgents } from "./helpers/spec-fixture.js";

async function withFixture(fn) {
  const fixture = await copyFixture();
  try {
    return await fn(fixture.dir);
  } finally {
    await fixture.cleanup();
  }
}

const agentsText = (dir) => readFile(join(dir, ".spec", "agents.json"), "utf8");
const options = { clock: FIXED_CLOCK, by: HUMAN };

test("create stores only a hash", async () => {
  await withFixture(async (dir) => {
    const { token } = await createToken(dir, { actor: "agent:claude-code", kind: "agent" }, options);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const text = await agentsText(dir);
    assert.match(text, /"tokenHash": "sha256:[0-9a-f]{64}"/);
    assert.ok(!text.includes(token));
    assert.equal(hashToken(token), JSON.parse(text).actors[0].tokenHash);
  });
});

test("create adds the actor", async () => {
  await withFixture(async (dir) => {
    await createToken(dir, { actor: "agent:claude-code", kind: "agent" }, options);
    const entry = JSON.parse(await agentsText(dir)).actors.find((actor) => actor.id === "agent:claude-code");
    assert.equal(entry.kind, "agent");
    assert.ok(!Object.hasOwn(entry, "permissions"));
  });
});

test("create replaces old hash", async () => {
  await withFixture(async (dir) => {
    const first = await createToken(dir, { actor: "agent:claude-code", kind: "agent" }, options);
    const second = await createToken(dir, { actor: "agent:claude-code", kind: "agent" }, options);
    assert.equal(await findActorByToken(dir, first.token), null);
    assert.equal((await findActorByToken(dir, second.token)).id, "agent:claude-code");
  });
});

test("find by token", async () => {
  await withFixture(async (dir) => {
    const { token } = await createToken(dir, { actor: "human:dev@example.com", kind: "human" }, options);
    assert.equal((await findActorByToken(dir, token)).id, "human:dev@example.com");
    assert.equal(await findActorByToken(dir, `${token.slice(0, -1)}x`), null);
    assert.equal(await findActorByToken(dir, null), null);
  });
});

test("revoke removes hash", async () => {
  await withFixture(async (dir) => {
    const { token } = await createToken(dir, { actor: "agent:claude-code", kind: "agent" }, options);
    assert.deepEqual(await revokeToken(dir, { actor: "agent:claude-code" }, options), { actor: "agent:claude-code", revoked: true });
    assert.equal(await findActorByToken(dir, token), null);
    const listed = await listTokens(dir);
    assert.deepEqual(listed.map(({ id, hasToken }) => ({ id, hasToken })), [{ id: "agent:claude-code", hasToken: false }]);
  });
});

test("revoke without hash", async () => {
  await withFixture(async (dir) => {
    await writeAgents(dir, { "agent-a": ["read"] });
    const before = await auditCount(dir);
    assert.deepEqual(await revokeToken(dir, { actor: "agent:agent-a" }, options), { actor: "agent:agent-a", revoked: false });
    assert.equal(await auditCount(dir), before);
  });
});

test("revoke unknown actor", async () => {
  await withFixture(async (dir) => {
    await assert.rejects(revokeToken(dir, { actor: "agent:nobody" }, options), (error) => error.code === "NOT_FOUND" && error.details.actor === "agent:nobody");
  });
});

test("kind must match prefix", async () => {
  await withFixture(async (dir) => {
    await assert.rejects(createToken(dir, { actor: "agent:x", kind: "human" }, options), (error) => error.code === "VALIDATION_FAILED");
  });
});

test("writes one audit record", async () => {
  await withFixture(async (dir) => {
    const before = await auditCount(dir);
    const { token } = await createToken(dir, { actor: "agent:claude-code", kind: "agent" }, options);
    assert.equal(await auditCount(dir), before + 1);
    const text = await readFile(join(dir, ".spec", "audit.jsonl"), "utf8");
    const record = JSON.parse(text.trim().split("\n").at(-1));
    assert.equal(record.operation, "token.create");
    assert.equal(record.target, "*");
    assert.equal(record.details.actor, "agent:claude-code");
    assert.deepEqual(record.actor, HUMAN);
    assert.ok(!text.includes(token));
  });
});

test("101st actor rejected", async () => {
  await withFixture(async (dir) => {
    await writeAgents(dir, Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`a${index}`, ["read"]])));
    await assert.rejects(createToken(dir, { actor: "agent:one-more", kind: "agent" }, options), (error) =>
      error.code === "VALIDATION_FAILED" && error.details.path === "actors");
  });
});

test("store must be initialized", async () => {
  await assert.rejects(createToken(join(import.meta.dirname, "no-such-store"), { actor: "agent:x", kind: "agent" }, options),
    (error) => error.code === "STORE_NOT_INITIALIZED");
});
