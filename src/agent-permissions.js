// Agent permissions from `.spec/agents.json` (product scope §6.5, specs/009-item-lifecycle plan).
// Human and system actors pass every check; no permission grants approve.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SpecError } from "./spec-errors.js";
import { validateAgents } from "./spec-schema.js";
import { parseStoredJson } from "./stable-json.js";

export const PERMISSIONS = Object.freeze(["read", "propose", "review"]);
export const DEFAULT_AGENT_PERMISSIONS = Object.freeze(["read", "propose"]);

const AGENTS_PATH = ".spec/agents.json";

export async function loadAgents(root) {
  let text;
  try {
    text = await readFile(join(root, ".spec", "agents.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { actors: [], defaultAgentPermissions: [...DEFAULT_AGENT_PERMISSIONS] };
    throw error;
  }
  const value = parseStoredJson(text, AGENTS_PATH);
  try {
    validateAgents(value);
  } catch (error) {
    if (error instanceof SpecError && error.code === "VALIDATION_FAILED") {
      throw new SpecError("STORE_CORRUPT", `Store file ${AGENTS_PATH} is corrupt: schema`, {
        path: AGENTS_PATH, reason: "schema", fields: error.details.fields
      });
    }
    throw error;
  }
  return {
    actors: value.actors ?? [],
    defaultAgentPermissions: value.defaultAgentPermissions ?? [...DEFAULT_AGENT_PERMISSIONS]
  };
}

export function actorKey(actor) {
  return `${actor.kind}:${actor.id}`;
}

export function permissionsFor(actor, config) {
  const key = actorKey(actor);
  const entry = (config?.actors ?? []).find((candidate) => candidate.id === key);
  if (entry && Array.isArray(entry.permissions)) return entry.permissions;
  return config?.defaultAgentPermissions ?? DEFAULT_AGENT_PERMISSIONS;
}

export function can(actor, permission, config) {
  if (actor.kind === "human" || actor.kind === "system") return true;
  return permissionsFor(actor, config).includes(permission);
}

export function requirePermission(actor, permission, config) {
  if (!can(actor, permission, config)) {
    throw new SpecError("PERMISSION_DENIED", `${actor.id} lacks the ${permission} permission`, {
      actor: actor.id, permission
    });
  }
}
