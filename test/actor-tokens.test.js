import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createToken, findActorByToken, hashToken, listTokens, revokeToken } from "../src/actor-tokens.js";
import { FIXED_CLOCK, FIXED_TIME, HUMAN, auditCount, copyFixture, writeAgents } from "./helpers/spec-fixture.js";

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

// ---------- spec 026: token expiry ----------

const DAY = 24 * 60 * 60 * 1000;
const daysAfter = (days) => new Date(Date.parse(FIXED_TIME) + days * DAY);

test("create sets a 90-day expiry by default and records it in the audit", async () => {
  await withFixture(async (dir) => {
    const result = await createToken(dir, { actor: "human:ana", kind: "human" }, options);
    assert.equal(result.expiresAt, daysAfter(90).toISOString());
    const entry = JSON.parse(await agentsText(dir)).actors.find((actor) => actor.id === "human:ana");
    assert.equal(entry.tokenExpiresAt, result.expiresAt);
    const audit = (await readFile(join(dir, ".spec", "audit.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line)).at(-1);
    assert.deepEqual(audit.details, { actor: "human:ana", expiresAt: result.expiresAt });
    const custom = await createToken(dir, { actor: "human:bo", kind: "human", expiresInDays: 30 }, options);
    assert.equal(custom.expiresAt, daysAfter(30).toISOString());
  });
});

test("create rejects an expiry outside 1 to 3650 whole days and writes nothing", async () => {
  await withFixture(async (dir) => {
    const before = await agentsText(dir).catch(() => null);
    for (const expiresInDays of [0, 3651, 2.5, Number.NaN, "30"]) {
      await assert.rejects(createToken(dir, { actor: "human:ana", kind: "human", expiresInDays }, options),
        (error) => error.code === "VALIDATION_FAILED" && error.details.path === "expires", String(expiresInDays));
    }
    assert.equal(await agentsText(dir).catch(() => null), before);
  });
});

test("a token works until its expiry and not after", async () => {
  await withFixture(async (dir) => {
    const { token } = await createToken(dir, { actor: "human:ana", kind: "human" }, options);
    assert.equal((await findActorByToken(dir, token, { now: daysAfter(89) })).id, "human:ana");
    assert.equal(await findActorByToken(dir, token, { now: daysAfter(90) }), null);
    assert.equal(await findActorByToken(dir, token, { now: daysAfter(91) }), null);
  });
});

test("a token created before expiry existed keeps working", async () => {
  await withFixture(async (dir) => {
    const { token } = await createToken(dir, { actor: "human:ana", kind: "human" }, options);
    const path = join(dir, ".spec", "agents.json");
    const config = JSON.parse(await readFile(path, "utf8"));
    delete config.actors.find((actor) => actor.id === "human:ana").tokenExpiresAt;
    await writeFile(path, JSON.stringify(config));
    assert.equal((await findActorByToken(dir, token, { now: daysAfter(5000) })).id, "human:ana");
    const listed = (await listTokens(dir, { clock: () => daysAfter(5000) })).find((entry) => entry.id === "human:ana");
    assert.deepEqual({ expiresAt: listed.expiresAt, expired: listed.expired }, { expiresAt: null, expired: false });
  });
});

test("revoke removes the expiry and list reports expiry state", async () => {
  await withFixture(async (dir) => {
    const { expiresAt } = await createToken(dir, { actor: "agent:claude-code", kind: "agent" }, options);
    const at = async (days) => (await listTokens(dir, { clock: () => daysAfter(days) })).find((entry) => entry.id === "agent:claude-code");
    assert.deepEqual(await at(1).then(({ expiresAt: e, expired }) => ({ e, expired })), { e: expiresAt, expired: false });
    assert.equal((await at(90)).expired, true);
    await revokeToken(dir, { actor: "agent:claude-code" }, options);
    const entry = JSON.parse(await agentsText(dir)).actors.find((actor) => actor.id === "agent:claude-code");
    assert.ok(!Object.hasOwn(entry, "tokenExpiresAt"));
    assert.deepEqual(await at(1).then(({ expiresAt: e, expired }) => ({ e, expired })), { e: null, expired: false });
  });
});
