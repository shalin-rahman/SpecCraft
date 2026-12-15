// Shared setup for spec 009 service tests. No tests in this file.
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/membership-app", import.meta.url));
export const FIXED_TIME = "2026-11-27T10:00:00.000Z";
export const FIXED_CLOCK = () => new Date(FIXED_TIME);
export const HUMAN = Object.freeze({ id: "dev@example.com", kind: "human" });
export const AGENT_A = Object.freeze({ id: "agent-a", kind: "agent" });
export const AGENT_B = Object.freeze({ id: "agent-b", kind: "agent" });
export const SYSTEM = Object.freeze({ id: "speccraft", kind: "system" });

export async function copyFixture() {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-"));
  await cp(FIXTURE_ROOT, dir, { recursive: true });
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

// Map of `relative path -> sha256` for every file under `.spec/` except `.cache/`.
export async function snapshotSpec(dir) {
  const result = {};
  async function walk(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (relativePath === ".cache") continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) await walk(absolute, relativePath);
      else result[relativePath] = createHash("sha256").update(await readFile(absolute)).digest("hex");
    }
  }
  await walk(join(dir, ".spec"), "");
  return result;
}

// Writes `.spec/agents.json`. `config` maps agent id to its permission list, e.g. { "agent-b": ["read", "review"] }.
export async function writeAgents(dir, config) {
  const actors = Object.entries(config).map(([id, permissions]) => ({
    id: `agent:${id}`, kind: "agent", createdAt: FIXED_TIME, permissions
  }));
  await writeFile(join(dir, ".spec", "agents.json"), `${JSON.stringify({ actors, defaultAgentPermissions: ["read", "propose"] }, null, 2)}\n`);
}

export async function auditCount(dir) {
  const text = await readFile(join(dir, ".spec", "audit.jsonl"), "utf8");
  return text.split("\n").filter((line) => line.trim()).length;
}
