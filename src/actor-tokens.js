// HTTP actor tokens kept as hashes in `.spec/agents.json` (specs/010-cli contract §8, product scope §6.5).
// A token is shown once by createToken and never stored, logged or written to the audit log.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { loadAgents } from "./agent-permissions.js";
import { persistAtomically } from "./file-job-queue.js";
import { SpecError } from "./spec-errors.js";
import { validateAgents } from "./spec-schema.js";
import { createSpecStore } from "./spec-store.js";
import { stableStringify } from "./stable-json.js";

const ACTOR_ID = /^(human|agent):[A-Za-z0-9._@-]{1,64}$/;
const MAX_ACTORS = 100;
const SYSTEM_ACTOR = Object.freeze({ kind: "system", id: "speccraft" });
const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TOKEN_DAYS = 90;
export const MAX_TOKEN_DAYS = 3650;
export const TOKEN_EXPIRY_WARNING_DAYS = 14;

// "none" (no token), "no-expiry" (created before spec 026), "expired", "soon" (within 14 days) or "ok".
export function tokenExpiryState(entry, now = new Date()) {
  if (typeof entry?.tokenHash !== "string") return "none";
  if (typeof entry.tokenExpiresAt !== "string") return "no-expiry";
  const left = Date.parse(entry.tokenExpiresAt) - now.getTime();
  if (left <= 0) return "expired";
  return left <= TOKEN_EXPIRY_WARNING_DAYS * DAY_MS ? "soon" : "ok";
}

function invalid(path, message, details = {}) {
  return new SpecError("VALIDATION_FAILED", `${path} ${message}`, { ...details, path, fields: [{ path, rule: "pattern", message }] });
}

function checkActorId(actor) {
  if (typeof actor !== "string" || !ACTOR_ID.test(actor)) {
    throw invalid("actor", "must be <human|agent>:<id> with a 1-64 character id of A-Z a-z 0-9 . _ @ -");
  }
}

export function hashToken(token) {
  return `sha256:${createHash("sha256").update(token, "utf8").digest("hex")}`;
}

async function openStore(root, clock) {
  const store = createSpecStore({ root, clock });
  if (!(await store.isInitialized())) throw new SpecError("STORE_NOT_INITIALIZED", "No SpecCraft store here; run speccraft init first", {});
  return store;
}

async function saveAgents(store, config) {
  validateAgents(config);
  await persistAtomically(join(store.paths.specDir, "agents.json"), stableStringify(config));
}

function auditEntry(operation, actor, by, extra = {}) {
  const verb = operation === "token.create" ? "created" : "revoked";
  return {
    operation, target: "*", beforeVersion: null, afterVersion: null,
    summary: `token ${verb} for ${actor}`, details: { actor, ...extra }, actor: { kind: by.kind, id: by.id }, idempotencyKey: null
  };
}

function checkExpiresInDays(days) {
  if (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_DAYS) {
    throw new SpecError("VALIDATION_FAILED", `expires must be a whole number of days from 1 to ${MAX_TOKEN_DAYS}`, {
      path: "expires", fields: [{ path: "expires", rule: "range", message: `must be an integer from 1 to ${MAX_TOKEN_DAYS}` }]
    });
  }
}

export async function createToken(root, { actor, kind, expiresInDays = DEFAULT_TOKEN_DAYS } = {}, { clock = () => new Date(), by = SYSTEM_ACTOR } = {}) {
  checkActorId(actor);
  if (!["human", "agent"].includes(kind) || !actor.startsWith(`${kind}:`)) {
    throw invalid("actor", `prefix must match --kind ${kind}`, { kind });
  }
  checkExpiresInDays(expiresInDays);
  const store = await openStore(root, clock);
  const token = randomBytes(32).toString("base64url");
  let expiresAt = null;
  await store.withLock(async () => {
    const config = await loadAgents(root);
    const actors = config.actors.map((entry) => ({ ...entry }));
    let entry = actors.find((candidate) => candidate.id === actor);
    if (!entry) {
      if (actors.length >= MAX_ACTORS) throw invalid("actors", `may hold at most ${MAX_ACTORS} entries`);
      // An agent gets no permissions key, so defaultAgentPermissions applies.
      entry = { id: actor, kind, createdAt: clock().toISOString() };
      actors.push(entry);
    }
    entry.tokenHash = hashToken(token);
    expiresAt = new Date(clock().getTime() + expiresInDays * DAY_MS).toISOString();
    entry.tokenExpiresAt = expiresAt;
    await saveAgents(store, { ...config, actors });
    await store.appendAudit(auditEntry("token.create", actor, by, { expiresAt }));
  });
  return { actor, token, expiresAt };
}

export async function revokeToken(root, { actor } = {}, { clock = () => new Date(), by = SYSTEM_ACTOR } = {}) {
  checkActorId(actor);
  const store = await openStore(root, clock);
  return store.withLock(async () => {
    const config = await loadAgents(root);
    const index = config.actors.findIndex((candidate) => candidate.id === actor);
    if (index < 0) throw new SpecError("NOT_FOUND", `No actor ${actor} in .spec/agents.json`, { actor });
    if (typeof config.actors[index].tokenHash !== "string") return { actor, revoked: false };
    const actors = config.actors.map((entry, position) => {
      if (position !== index) return entry;
      const { tokenHash: removed, tokenExpiresAt: alsoRemoved, ...rest } = entry;
      return rest;
    });
    await saveAgents(store, { ...config, actors });
    await store.appendAudit(auditEntry("token.revoke", actor, by));
    return { actor, revoked: true };
  });
}

export async function listTokens(root, { clock = () => new Date() } = {}) {
  await openStore(root);
  const config = await loadAgents(root);
  const now = clock();
  return config.actors.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    hasToken: typeof entry.tokenHash === "string",
    expiresAt: typeof entry.tokenHash === "string" ? entry.tokenExpiresAt ?? null : null,
    expired: tokenExpiryState(entry, now) === "expired",
    createdAt: entry.createdAt,
    permissions: entry.kind === "agent" ? [...(entry.permissions ?? config.defaultAgentPermissions)] : null
  }));
}

// Returns the agents.json entry for the token, or null. Used by the HTTP adapter (spec 011).
// An expired token gives null, like an unknown one (spec 026); a token without tokenExpiresAt never expires.
export async function findActorByToken(root, token, { now = new Date() } = {}) {
  if (typeof token !== "string" || token.length === 0) return null;
  const wanted = Buffer.from(hashToken(token), "utf8");
  const config = await loadAgents(root);
  let match = null;
  for (const entry of config.actors) {
    if (typeof entry.tokenHash !== "string") continue;
    const stored = Buffer.from(entry.tokenHash, "utf8");
    if (stored.length === wanted.length && timingSafeEqual(stored, wanted)) match = entry;
  }
  return match && tokenExpiryState(match, now) !== "expired" ? match : null;
}
