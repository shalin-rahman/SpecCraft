import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actorKey, can, loadAgents, requirePermission } from "../src/agent-permissions.js";
import { AGENT_A, AGENT_B, HUMAN } from "./helpers/spec-fixture.js";

const roots = [];
after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

async function tempRoot() {
  const root = await mkdtemp(join(tmpdir(), "speccraft-agents-"));
  roots.push(root);
  await mkdir(join(root, ".spec"));
  return root;
}

const config = {
  actors: [{ id: "agent:agent-b", kind: "agent", createdAt: "2026-11-27T10:00:00.000Z", permissions: ["read", "review"] }],
  defaultAgentPermissions: ["read", "propose"]
};

test("missing file gives defaults", async () => {
  assert.deepEqual(await loadAgents(await tempRoot()), { actors: [], defaultAgentPermissions: ["read", "propose"] });
});

test("humans and system pass", () => {
  assert.equal(can(HUMAN, "review", config), true);
  assert.equal(can({ id: "speccraft", kind: "system" }, "review", config), true);
});

test("listed agent uses its list", () => {
  assert.equal(can(AGENT_B, "propose", config), false);
  assert.equal(can(AGENT_B, "review", config), true);
});

test("unlisted agent uses default", () => {
  assert.equal(can(AGENT_A, "review", config), false);
  assert.equal(can(AGENT_A, "read", config), true);
});

test("empty permissions", () => {
  const empty = { ...config, actors: [{ ...config.actors[0], id: "agent:agent-a", permissions: [] }] };
  assert.equal(can(AGENT_A, "read", empty), false);
});

test("invalid file is corrupt", async () => {
  const root = await tempRoot();
  await writeFile(join(root, ".spec", "agents.json"),
    '{"actors":[{"id":"agent:x","kind":"agent","createdAt":"2026-11-27T10:00:00.000Z","permissions":["approve"]}]}');
  await assert.rejects(loadAgents(root), (error) => {
    assert.equal(error.code, "STORE_CORRUPT");
    assert.equal(error.details.path, ".spec/agents.json");
    return true;
  });
});

test("actorKey", () => {
  assert.equal(actorKey(AGENT_B), "agent:agent-b");
});

test("requirePermission throws", () => {
  assert.throws(() => requirePermission(AGENT_A, "review", config), (error) => {
    assert.equal(error.code, "PERMISSION_DENIED");
    assert.deepEqual(error.details, { actor: "agent-a", permission: "review" });
    return true;
  });
});
