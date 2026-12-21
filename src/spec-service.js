// Service layer over the `.spec/` store (specs/009-item-lifecycle, contract in contracts/service.md).
// Every interface (CLI, MCP, HTTP, web UI) calls these methods; none of them reads `.spec/` directly.
// Mutations run under the store lock, write one audit record, and support dryRun and idempotencyKey.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { AGENT_TARGETS, mergeAgentSection, renderAgentSection } from "./agent-files.js";
import { tokenExpiryState } from "./actor-tokens.js";
import { can, loadAgents, requirePermission } from "./agent-permissions.js";
import { BabelEvidenceProvider, lineRangeHash } from "./evidence-provider.js";
import { FINDINGS_INDEX, recordFindings } from "./findings.js";
import {
  TRACE_DEFAULT_DEPTH, TRACE_MAX_DEPTH, createImpactContext, impactFromItem, impactFromPaths, trace as traceFrom
} from "./impact.js";
import { createDefaultParserRegistry } from "./parser-adapter.js";
import { isTestFile } from "./code-graph.js";
import { MAX_BUDGET, MIN_BUDGET, compileContextPackage } from "./context-compiler.js";
import { ACTIONS, LINK_ACTIONS, applyTransition, canTransition, initialStatus, isBlank } from "./lifecycle.js";
import { resolveInsideRoot } from "./path-guard.js";
import { persistAtomically } from "./file-job-queue.js";
import { listToolNames } from "./mcp-server.js";
import { createProviderRouter } from "./provider-router.js";
import { SCAN_CACHE_FILE, createCachingRegistry, incrementalScan, loadScanCache, scanSettings } from "./scan-cache.js";
import { CODE_PREFIX } from "./spec-graph.js";
import { redactSecrets } from "./redaction.js";
import { REVERSE_KINDS, planCandidates } from "./reverse-engineer.js";
import {
  CATEGORIES, DETECTORS, REVIEWED_TYPES, SEVERITIES, itemText, parseRequirementDoc, runDetectors, scoreTargets
} from "./review-engine.js";
import { SpecError } from "./spec-errors.js";
import {
  collapse, exportBody, filePriority, isHandEdited, nextFolderNumber, oneLine, parseSpeckitSpec, readExportMarker,
  renderSpeckitSpec, slugify, titleFromStatement
} from "./speckit-bridge.js";
import {
  ACTOR_KINDS, CHANGESET_STATUSES, CODE_REF_PATTERN, ITEM_TYPES, PREFIXES, SOURCES, compareIds, formatId, parseId,
  validateChangeset, validateItem, validateLink
} from "./spec-schema.js";
import { SEVERITY_ORDER, compareSpecToCode, worstSeverity } from "./spec-vs-code.js";
import { createSpecStore } from "./spec-store.js";
import { stableStringify } from "./stable-json.js";

const IDEMPOTENCY_CACHE = "idempotency.json";
const IDEMPOTENCY_LIMIT = 1000;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
const HISTORY_LIMIT = 50;
const WRITE_CONCURRENCY = 16;
const PRELOAD_CONCURRENCY = 32;
// Code facts built from a scan cache alone, by cache object then scan revision (codeFacts recheck, spec 029).
const CACHED_FACTS = new WeakMap();
// Context lookups per code graph and per scan, built once (spec 029).
const CODE_INFO = new WeakMap();
const SCANNED_PATHS = new WeakMap();
// Rounds of "recheck the files the package used, compile again" before the last compile is returned.
const CONTEXT_RECHECK_ROUNDS = 3;
const EXCERPT_LIMIT = 500;
const SNIPPET_LIMIT = 160;
const STALE_LOCK_MS = 10 * 60 * 1000;
const MIN_NODE_MAJOR = 22;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const FILE_EVIDENCE_KINDS = ["code", "test", "doc"];
const EVIDENCE_KINDS = ["code", "test", "doc", "human-note", "llm"];
const ITEM_REVIEW_VERDICTS = ["approve", "request-changes", "comment"];
const CHANGESET_REVIEW_VERDICTS = ["approve", "request-changes", "reject", "comment"];
const HIDDEN_FROM_SEARCH = ["deprecated", "rejected"];
const RESOLUTIONS = ["fixed", "accepted-risk", "false-positive"];
const FINDING_LIST_STATES = ["open", "resolved", "all"];
// Reverse-engineered candidates are written by the tool; the caller is the audit actor (spec 013 plan decision 5).
const SYSTEM_ACTOR = Object.freeze({ id: "speccraft", kind: "system" });
const LLM_CATEGORIES = ["ambiguity", "incompleteness", "contradiction", "duplicate"];
const LLM_TARGET_LIMIT = 50;
const LLM_PER_TARGET = 5;

// Fields the caller may not set on createItem; the service owns them.
const CREATE_READ_ONLY = ["id", "status", "version", "createdAt", "createdBy", "updatedAt", "updatedBy", "history", "reviews"];
// Fields the caller may not patch; status changes go through transition.
const PATCH_READ_ONLY = ["id", "type", "status", "version", "source", "createdAt", "createdBy", "updatedAt", "updatedBy",
  "history", "reviews"];
const CLARIFICATION_READ_ONLY = ["answer", "answeredBy", "answeredAt"];
// Evidence is tied to its content hash; changing what it points at would break sync checks.
const EVIDENCE_READ_ONLY = ["kind", "locator", "excerpt", "contentHash", "capturedAt"];

// Spec-vs-code (spec 014 data model "Sync and verify results" and "Findings").
const VERIFICATION_CACHE = "verification.json";
const SYNC_DETECTORS = Object.freeze(["sync.contradiction", "sync.missing", "sync.partial", "sync.stale", "sync.undocumented",
  "sync.unverifiable"]);
const SYNC_PATH_LIMIT = 100;

// Spec Kit interop and agent files (specs/017-speckit-agent-interop).
const IMPORT_CONFIDENCE = 0.6;
const IMPORT_FILE_LIMIT = 1_000_000;
const RULE_LINK_TYPES = ["governed-by", "constrained-by"];
const EDITABLE_STATUSES = ["approved", "draft", "proposed"];
const CHANGESET_OPERATION_LIMIT = 100;
const EXPORT_IDS_LIMIT = 1000;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const isItemId = (value) => {
  const parsed = parseId(value);
  return Boolean(parsed) && parsed.prefix !== "LINK" && parsed.prefix !== "CS";
};
const normalize = (value) => JSON.parse(JSON.stringify(value));

function invalid(path, rule, message, extra = {}) {
  return new SpecError("VALIDATION_FAILED", `${path || "input"} ${message}`, { ...extra, fields: [{ path, rule, message }] });
}

function checkActor(actor) {
  const ok = isObject(actor) && typeof actor.id === "string" && actor.id.length >= 1 && actor.id.length <= 100 &&
    !CONTROL_CHARS.test(actor.id) && ACTOR_KINDS.includes(actor.kind);
  if (!ok) throw invalid("actor", "type", "must be { id, kind } with a 1-100 character id and a known kind");
  return Object.freeze({ id: actor.id, kind: actor.kind });
}

function readOptions(options, { allowRationale = false } = {}) {
  if (options === undefined || options === null) return { dryRun: false, idempotencyKey: null, rationale: undefined };
  if (!isObject(options)) throw invalid("options", "type", "must be an object");
  const { dryRun = false, idempotencyKey = null, rationale } = options;
  if (typeof dryRun !== "boolean") throw invalid("options.dryRun", "type", "must be a boolean");
  if (idempotencyKey !== null && (typeof idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey))) {
    throw invalid("options.idempotencyKey", "pattern", "must match ^[A-Za-z0-9._:-]{1,200}$");
  }
  if (rationale !== undefined && (!allowRationale || typeof rationale !== "string")) {
    throw invalid("options.rationale", allowRationale ? "type" : "unknown", allowRationale ? "must be a string" : "is only accepted by updateItem");
  }
  return { dryRun, idempotencyKey, rationale };
}

function checkLimit(value, path, max) {
  if (!Number.isInteger(value) || value < 1 || value > max) throw invalid(path, "max", `must be an integer from 1 to ${max}`);
}

function checkText(value, path, max) {
  if (typeof value !== "string" || value.trim().length === 0) throw invalid(path, "required", "is required");
  if (value.length > max) throw invalid(path, "maxLength", `must have at most ${max} characters`);
}

function pushHistory(history, entry) {
  return [...(history ?? []), entry].slice(-HISTORY_LIMIT);
}

function mergeIds(existing, added) {
  return [...new Set([...(existing ?? []), ...added])];
}

function clarificationTitle(question) {
  const text = question.trim();
  if (text.length <= 80) return text;
  const cut = text.slice(0, 80);
  const space = cut.lastIndexOf(" ");
  return (space > 40 ? cut.slice(0, space) : cut).trim();
}

function snippetFor(statement, needle) {
  const text = String(statement ?? "");
  const index = text.toLowerCase().indexOf(needle);
  const start = index < 0 ? 0 : Math.max(0, Math.min(index - Math.floor((SNIPPET_LIMIT - needle.length) / 2), text.length - SNIPPET_LIMIT));
  return redactSecrets(text.slice(start, start + SNIPPET_LIMIT));
}

function countBy(values, keyOf) {
  const counts = {};
  for (const value of values) {
    const key = keyOf(value);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

// findingsWriter: the spec 012 writer that sync records findings through; null runs sync without findings (tests).
export function createSpecService({
  root, clock = () => new Date(), actor, fetchImpl, evidenceProvider, findingsWriter = recordFindings,
  parserRegistry = createDefaultParserRegistry()
} = {}) {
  const store = createSpecStore({ root, clock });
  const who = checkActor(actor);
  const isHuman = who.kind === "human";

  // ---------- permissions ----------

  async function requireAgent(permission) {
    if (who.kind !== "agent") return;
    requirePermission(who, permission, await loadAgents(root));
  }

  const requireRead = () => requireAgent("read");

  function humanApprovalRequired(action, extra = {}) {
    return new SpecError("HUMAN_APPROVAL_REQUIRED", `${action} needs a human actor`, { actor: who.id, action, ...extra });
  }

  function permissionDenied(permission, extra = {}) {
    return new SpecError("PERMISSION_DENIED", `${who.id} may not ${permission} here`, { actor: who.id, permission, ...extra });
  }

  const isCreator = (record) => record.createdBy?.id === who.id && record.createdBy?.kind === who.kind;

  // ---------- record lookups ----------

  async function findItem(id) {
    try {
      return await store.readItem(id);
    } catch (error) {
      if (error instanceof SpecError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }

  async function findLink(id) {
    try {
      return await store.readLink(id);
    } catch (error) {
      if (error instanceof SpecError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }

  function requireItemId(id) {
    if (!isItemId(id)) throw invalid("id", "pattern", "must be an item ID");
  }

  // Loads evidence items named by the caller; a missing ID is NOT_FOUND with details.id.
  async function loadEvidence(ids, path = "evidence") {
    if (ids === undefined) return [];
    if (!Array.isArray(ids)) throw invalid(path, "type", "must be an array of EVD IDs");
    const items = [];
    for (const id of ids) {
      if (parseId(id)?.prefix !== "EVD") throw invalid(path, "pattern", "must contain only EVD IDs");
      items.push(await store.readItem(id));
    }
    return items;
  }

  // True when at least one ID names an existing evidence item that is not rejected.
  async function hasUsableEvidence(ids) {
    for (const id of ids ?? []) {
      const evidence = parseId(id)?.prefix === "EVD" ? await findItem(id) : null;
      if (evidence && evidence.status !== "rejected") return true;
    }
    return false;
  }

  async function assertApiUnique(candidate, pending = new Map()) {
    if (candidate.type !== "api") return;
    const byId = new Map((await store.listItems({ type: "api" })).map((item) => [item.id, item]));
    for (const [id, item] of pending) if (item.type === "api") byId.set(id, item);
    for (const other of byId.values()) {
      if (other.id === candidate.id || HIDDEN_FROM_SEARCH.includes(other.status)) continue;
      if (other.method === candidate.method && other.path === candidate.path) {
        throw invalid("path", "unique", `${candidate.method} ${candidate.path} already exists as ${other.id}`, { existing: other.id });
      }
    }
  }

  async function assertEndpoint(ref, created = new Map()) {
    if (!isItemId(ref) || created.has(ref)) return;
    await store.readItem(ref);
  }

  async function assertLinkUnique({ from, to, type }, pending = []) {
    const existing = [...(await store.listLinks({ from, to, type })), ...pending.filter((link) =>
      link.from === from && link.to === to && link.type === type)];
    const clash = existing.find((link) => link.status !== "rejected");
    if (clash) throw invalid("to", "unique", `a ${type} link from ${from} to ${to} already exists`, { existing: clash.id });
  }

  // ---------- record builders ----------

  function historyEntry(ctx, action, version, { changeset = null, note } = {}) {
    const entry = { action, actor: who, at: ctx.now, version, changeset };
    if (note) entry.note = note.slice(0, 200);
    return entry;
  }

  // Next version of an item: bumps version and stamps; adds a history entry when action is given.
  function nextItem(ctx, item, changes, action, extra) {
    const version = item.version + 1;
    const next = { ...item, ...changes, version, updatedAt: ctx.now, updatedBy: who };
    if (action) next.history = pushHistory(item.history, historyEntry(ctx, action, version, extra));
    return next;
  }

  function nextRecord(ctx, record, changes) {
    return { ...record, ...changes, version: record.version + 1, updatedAt: ctx.now, updatedBy: who };
  }

  function sourceAndConfidence(input) {
    let { source, confidence } = input;
    if (who.kind === "human") {
      source ??= "human";
      if (!["human", "imported"].includes(source)) throw invalid("source", "enum", "must be human or imported for a human actor");
    } else if (who.kind === "agent") {
      source ??= "inferred";
      if (!["inferred", "imported"].includes(source)) throw invalid("source", "enum", "must be inferred or imported for an agent");
    } else if (source === undefined) {
      throw invalid("source", "required", "is required for a system actor");
    } else if (!SOURCES.includes(source)) {
      throw invalid("source", "enum", `must be one of: ${SOURCES.join(", ")}`);
    }
    confidence ??= source === "human" ? 1 : 0.5;
    if (typeof confidence === "number") {
      if (who.kind === "agent") confidence = Math.min(confidence, 0.8);
      if (source === "inferred") confidence = Math.min(confidence, 0.6);
    }
    return { source, confidence };
  }

  function checkNewItemInput(input, base = "") {
    const at = (key) => (base ? `${base}.${key}` : key);
    if (!isObject(input)) throw invalid(base || "input", "type", "must be an object");
    for (const key of CREATE_READ_ONLY) {
      if (input[key] !== undefined) throw invalid(at(key), "consistency", "read-only field; set by the service");
    }
    if (!ITEM_TYPES.includes(input.type)) throw invalid(at("type"), "enum", `must be one of: ${ITEM_TYPES.join(", ")}`);
    if (input.type === "clarification") throw invalid(at("type"), "enum", "use createClarification");
    if (input.type === "evidence") throw invalid(at("type"), "enum", "use addEvidence");
    if (input.type === "finding") throw invalid(at("type"), "enum", "findings are created by review and sync");
  }

  function newItemRecord(ctx, input, { id, status, source, confidence, history, reviews = [] }) {
    const { type, title, statement, tags = [], evidence = [], source: ignoredSource, confidence: ignoredConfidence, ...typeFields } = input;
    const item = {
      ...typeFields, id, type, title, statement, status, source, confidence, version: 1, tags, evidence, reviews, history,
      createdAt: ctx.now, createdBy: who, updatedAt: ctx.now, updatedBy: who
    };
    if (type === "requirement" && item.priority === undefined) item.priority = "medium";
    return validateItem(item);
  }

  function checkPatch(item, patch, base = "patch") {
    if (!isObject(patch) || Object.keys(patch).length === 0) throw invalid(base, "required", "must change at least one field");
    for (const key of PATCH_READ_ONLY) {
      if (Object.hasOwn(patch, key)) throw invalid(key, "consistency", "read-only field; use transition");
    }
    if (item.type === "evidence") {
      for (const key of EVIDENCE_READ_ONLY) {
        if (Object.hasOwn(patch, key)) throw invalid(key, "consistency", "read-only field; add new evidence instead");
      }
    }
    if (item.type === "clarification") {
      for (const key of CLARIFICATION_READ_ONLY) {
        if (Object.hasOwn(patch, key)) throw invalid(key, "consistency", "read-only field; use answerClarification");
      }
      if (Object.hasOwn(patch, "state")) {
        if (patch.state !== "withdrawn") throw invalid("state", "consistency", "only withdrawn can be set here; use answerClarification");
        if (item.state !== "open") {
          throw new SpecError("INVALID_TRANSITION", `Cannot withdraw ${item.id} from ${item.state}`, { id: item.id, status: item.state, action: "withdraw" });
        }
        if (!isHuman && !isCreator(item)) throw permissionDenied("withdraw", { id: item.id });
      }
    }
  }

  async function checkPatchReferences(merged, patch) {
    if (patch.evidence !== undefined) await loadEvidence(patch.evidence);
    if (patch.target !== undefined && merged.type === "clarification") await store.readItem(patch.target);
  }

  function recordPath(kind, value) {
    switch (kind) {
      case "item": return `.spec/items/${value.type}/${value.id}.json`;
      case "link": return `.spec/links/${value.id}.json`;
      case "changeset": return `.spec/changesets/${value.id}.json`;
      default: throw new TypeError(`Unknown file kind ${kind}`);
    }
  }

  // ---------- mutation runner (contract §2.2) ----------

  async function readIdempotency() {
    try {
      const cache = await store.readCache(IDEMPOTENCY_CACHE);
      return isObject(cache) && Array.isArray(cache.entries) ? cache : { entries: [] };
    } catch {
      return { entries: [] };
    }
  }

  async function rememberResponse(cache, entry) {
    const entries = [...cache.entries, entry].slice(-IDEMPOTENCY_LIMIT);
    try {
      await store.writeCache(IDEMPOTENCY_CACHE, { entries });
    } catch {
      // The cache is disposable: losing it only loses retry protection.
    }
  }

  async function writeFileEntry(entry) {
    if (entry.kind === "link" && entry.action === "delete") return store.removeLink(entry.id);
    const args = { expectedVersion: entry.expectedVersion };
    if (entry.kind === "item") return store.writeItem({ ...args, item: entry.value });
    if (entry.kind === "link") return store.writeLink({ ...args, link: entry.value });
    return store.writeChangeset({ ...args, changeset: entry.value });
  }

  // New files go first and in parallel: nothing stored points at them yet, and sync can create thousands of
  // findings at once (spec 019 benchmark, scanFullMs). Updates and deletes follow one at a time, in order, and
  // only after every create succeeded, as before.
  async function writeFileEntries(files) {
    const creates = files.filter((entry) => entry.action === "create");
    const rest = files.filter((entry) => entry.action !== "create");
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, creates.length) }, async () => {
      while (next < creates.length) {
        const entry = creates[next];
        next += 1;
        await writeFileEntry(entry);
      }
    }));
    for (const entry of rest) await writeFileEntry(entry);
  }

  function createContext(project) {
    const working = structuredClone(project);
    const now = clock();
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("clock must return a valid Date");
    let projectChanged = false;
    const ctx = {
      now: now.toISOString(),
      project: working,
      nextId(prefix) {
        working.counters[prefix] += 1;
        projectChanged = true;
        return formatId(prefix, working.counters[prefix]);
      },
      actor: who,
      store,
      projectChanged: () => projectChanged,
      captureEvidence: (input) => captureEvidence(ctx, input)
    };
    return ctx;
  }

  // `work(ctx)` returns { result, files, audit, error? }. Only this function writes.
  // `error` lets a method commit a record and then fail (a conflicted change set apply).
  async function mutate(method, args, options, precheck, work) {
    if (precheck) await precheck();
    await store.readProject();
    const run = async () => {
      const payloadHash = options.idempotencyKey && !options.dryRun
        ? `sha256:${sha256Hex(stableStringify({ method, args }))}`
        : null;
      let cache = null;
      if (payloadHash) {
        cache = await readIdempotency();
        const hit = cache.entries.find((entry) => entry.actorId === who.id && entry.key === options.idempotencyKey);
        if (hit) {
          if (hit.payloadHash !== payloadHash) {
            throw new SpecError("IDEMPOTENCY_MISMATCH", "This idempotency key was used with a different request", {
              idempotencyKey: options.idempotencyKey
            });
          }
          return hit.response;
        }
      }
      const ctx = createContext(await store.readProject());
      const outcome = await work(ctx);
      const files = outcome.files ?? [];
      const writes = [];
      if (ctx.projectChanged()) writes.push({ path: ".spec/project.json", action: "update" });
      for (const entry of files) {
        writes.push({ path: entry.action === "delete" ? `.spec/links/${entry.id}.json` : recordPath(entry.kind, entry.value), action: entry.action });
      }
      // A cache entry marked `listed` is part of the method's result (sync's verification.json), so callers see it planned.
      for (const entry of outcome.cache ?? []) {
        if (entry.listed) writes.push({ path: `.spec/.cache/${entry.name}`, action: "update" });
      }
      // Files outside .spec/ (spec 017: exported spec.md, AGENTS.md, CLAUDE.md), written after the store records.
      for (const entry of outcome.repoFiles ?? []) {
        writes.push({ path: entry.path, action: entry.action, bytes: Buffer.byteLength(entry.content, "utf8") });
      }
      if (options.dryRun) {
        if (outcome.error) throw outcome.error;
        return normalize({ result: outcome.result, writes, auditRecord: null });
      }
      if (ctx.projectChanged()) await store.writeProject(ctx.project);
      await writeFileEntries(files);
      for (const entry of outcome.repoFiles ?? []) await persistAtomically(entry.absolute, entry.content);
      for (const entry of outcome.cache ?? []) {
        try {
          await store.writeCache(entry.name, entry.value);
        } catch {
          // Cache files are rebuilt when missing or unreadable.
        }
      }
      let auditRecord = null;
      if (outcome.audit) {
        auditRecord = await store.appendAudit({
          details: {}, ...outcome.audit, actor: who, idempotencyKey: options.idempotencyKey
        });
      }
      if (outcome.error) throw outcome.error;
      const response = normalize({ result: outcome.result, writes, auditRecord });
      if (payloadHash) {
        await rememberResponse(cache, { actorId: who.id, key: options.idempotencyKey, payloadHash, response, at: ctx.now });
      }
      return response;
    };
    return options.dryRun ? run() : store.withLock(run);
  }

  // ---------- init (contract §2.7) ----------

  async function init({ name } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    if (!["human", "system"].includes(who.kind)) throw permissionDenied("init");
    const gitignore = join(root, ".gitignore");
    const existed = async (path) => stat(path).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    const gitignoreExisted = await existed(gitignore);
    if (options.dryRun) {
      if (await store.isInitialized()) return { result: { created: false, project: await store.readProject() }, writes: [], auditRecord: null };
      const writes = [];
      for (const folder of ["items", "links", "changesets", ".cache"]) {
        if (!(await existed(join(store.paths.specDir, folder)))) writes.push({ path: `.spec/${folder}/`, action: "create" });
      }
      writes.push({ path: ".spec/project.json", action: "create" });
      if (!(await existed(store.paths.auditFile))) writes.push({ path: ".spec/audit.jsonl", action: "create" });
      writes.push({ path: ".gitignore", action: gitignoreExisted ? "update" : "create" });
      return { result: { created: true, project: null }, writes, auditRecord: null };
    }
    const outcome = await store.init(name === undefined ? {} : { name });
    const writes = outcome.writes.map((path) => ({
      path, action: path === ".gitignore" && gitignoreExisted ? "update" : "create"
    }));
    return normalize({ result: { created: outcome.created, project: outcome.project }, writes, auditRecord: null });
  }

  // ---------- read methods (contract §3) ----------

  async function getProject() {
    await requireRead();
    const project = await store.readProject();
    const items = await store.listItems({}, { shared: true });
    const links = await store.listLinks({}, { shared: true });
    const changesets = await store.listChangesets({}, { shared: true });
    const agents = await loadAgents(root);
    return {
      project,
      counts: { byType: countBy(items, (item) => item.type), byStatus: countBy(items, (item) => item.status) },
      links: { total: links.length, byStatus: countBy(links, (link) => link.status) },
      changesets: {
        open: changesets.filter((changeset) => changeset.status === "open").length,
        conflicted: changesets.filter((changeset) => changeset.status === "conflicted").length
      },
      agents: {
        actors: agents.actors.map(({ id, kind, permissions }) => (permissions ? { id, kind, permissions } : { id, kind })),
        defaultAgentPermissions: agents.defaultAgentPermissions
      }
    };
  }

  async function getItem(id, { type } = {}) {
    await requireRead();
    requireItemId(id);
    if (type !== undefined && type !== parseId(id).type) throw new SpecError("NOT_FOUND", `No ${type} ${id}`, { id, type });
    const item = await store.readItem(id);
    const links = await store.listLinks({}, { shared: true });
    return {
      item,
      links: {
        outgoing: structuredClone(links.filter((link) => link.from === id)),
        incoming: structuredClone(links.filter((link) => link.to === id))
      }
    };
  }

  async function listItems({ type, status, source, tag, limit = 100, cursor } = {}) {
    await requireRead();
    checkLimit(limit, "limit", 500);
    if (cursor !== undefined && cursor !== null && !parseId(cursor)) throw invalid("cursor", "pattern", "must be an ID from nextCursor");
    // Without a content filter the page follows from the IDs, which are the file names: read only the page's
    // records (specs/022-paged-item-listing). A corrupt record off the page is not reported by this call.
    if (status === undefined && source === undefined && tag === undefined) {
      const ids = (await store.listItemIds({ type }))
        .sort(compareIds)
        .filter((id) => !cursor || compareIds(id, cursor) > 0);
      const pageIds = ids.slice(0, limit);
      // A file removed since the directory read (a checkout during the call) is left out.
      const items = (await Promise.all(pageIds.map((id) => findItem(id)))).filter(Boolean);
      return { items, nextCursor: ids.length > limit ? pageIds.at(-1) : null };
    }
    const statuses = status === undefined ? null : Array.isArray(status) ? status : [status];
    const items = (await store.listItems({ type, source, tag }, { shared: true }))
      .filter((item) => !statuses || statuses.includes(item.status))
      .sort((a, b) => compareIds(a.id, b.id))
      .filter((item) => !cursor || compareIds(item.id, cursor) > 0);
    const page = structuredClone(items.slice(0, limit));
    return { items: page, nextCursor: items.length > limit ? page.at(-1).id : null };
  }

  async function search({ q, type, status, limit = 20 } = {}) {
    await requireRead();
    if (typeof q !== "string" || q.trim().length < 1 || q.trim().length > 200) throw invalid("q", "required", "must be 1-200 characters");
    checkLimit(limit, "limit", 100);
    const needle = q.trim().toLowerCase();
    const statuses = status === undefined ? null : Array.isArray(status) ? status : [status];
    const results = [];
    for (const item of await store.listItems({ type }, { shared: true })) {
      if (statuses ? !statuses.includes(item.status) : HIDDEN_FROM_SEARCH.includes(item.status)) continue;
      let score = 0;
      if (item.title.toLowerCase().includes(needle)) score += 2;
      if (item.statement.toLowerCase().includes(needle)) score += 1;
      for (const tagValue of item.tags ?? []) if (tagValue.toLowerCase().includes(needle)) score += 1;
      if (score === 0) continue;
      results.push({ item, score });
    }
    results.sort((a, b) => b.score - a.score || compareIds(a.item.id, b.item.id));
    // Snippets (and their secret redaction) only for the page returned: a common word can match thousands of
    // findings, and redacting every match cost ~500 ms per search at 10k files (spec 019 benchmark, mcpP95Ms).
    return {
      results: results.slice(0, limit).map(({ item, score }) => ({
        id: item.id, type: item.type, status: item.status, title: item.title, score, snippet: snippetFor(item.statement, needle)
      }))
    };
  }

  async function getLink(id) {
    await requireRead();
    if (parseId(id)?.prefix !== "LINK") throw invalid("id", "pattern", "must be a LINK ID");
    return { link: await store.readLink(id) };
  }

  async function listLinks(filters = {}) {
    await requireRead();
    return { links: await store.listLinks(filters) };
  }

  async function getChangeset(id) {
    await requireRead();
    if (parseId(id)?.prefix !== "CS") throw invalid("id", "pattern", "must be a CS ID");
    return { changeset: await store.readChangeset(id) };
  }

  async function listChangesets({ status } = {}) {
    await requireRead();
    if (status !== undefined && !CHANGESET_STATUSES.includes(status)) throw invalid("status", "enum", `must be one of: ${CHANGESET_STATUSES.join(", ")}`);
    return { changesets: await store.listChangesets({ status }) };
  }

  async function readAudit({ since, target, limit = 100 } = {}) {
    await requireRead();
    const records = await store.readAudit({ since, target, limit });
    const verification = await store.verifyAudit();
    return { records, verified: verification.ok };
  }

  // ---------- item mutations (contract §4) ----------

  async function createItem(input, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("createItem", [input], options, () => requireAgent("propose"), async (ctx) => {
      checkNewItemInput(input);
      const { source, confidence } = sourceAndConfidence(input);
      const id = ctx.nextId(PREFIXES[input.type]);
      const item = newItemRecord(ctx, input, {
        id, status: initialStatus({ source, actor: who }), source, confidence, history: [historyEntry(ctx, "create", 1)]
      });
      await loadEvidence(item.evidence);
      await assertApiUnique(item);
      return {
        result: { item },
        files: [{ kind: "item", value: item, expectedVersion: 0, action: "create" }],
        audit: { operation: "item.create", target: id, beforeVersion: null, afterVersion: 1, summary: `create ${id}` }
      };
    });
  }

  async function updateItem(id, patch, rawOptions) {
    const { expectedVersion, ...rest } = isObject(rawOptions) ? rawOptions : {};
    const options = readOptions(isObject(rawOptions) ? rest : rawOptions, { allowRationale: true });
    if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
      throw invalid("options.expectedVersion", "type", "must be an integer >= 1");
    }
    return mutate("updateItem", [id, patch, { rationale: options.rationale, expectedVersion }], options, async () => {
      if (parseId(id)?.prefix === "FIND") throw invalid("id", "pattern", "use resolveFinding");
      requireItemId(id);
      await requireAgent("propose");
    }, async (ctx) => {
      const item = await store.readItem(id);
      // Optional caller check (spec 011 A3); the store still checks the version it read.
      if (expectedVersion !== undefined && item.version !== expectedVersion) throw versionConflict(id, expectedVersion, item.version);
      checkPatch(item, patch);
      if (item.status === "draft" || item.status === "proposed") {
        if (!isHuman && !isCreator(item)) throw permissionDenied("propose", { id, reason: "only the creator may edit in place" });
        const next = validateItem(nextItem(ctx, item, patch, "update"));
        await checkPatchReferences(next, patch);
        await assertApiUnique(next);
        return {
          result: { item: next, changeset: null },
          files: [{ kind: "item", value: next, expectedVersion: item.version, action: "update" }],
          audit: { operation: "item.update", target: id, beforeVersion: item.version, afterVersion: next.version, summary: `update ${id}` }
        };
      }
      if (item.status === "approved") {
        const changeset = await buildChangeset(ctx, {
          title: `Update ${id}`,
          rationale: options.rationale ?? "Edit of approved item",
          operations: [{ op: "update", target: id, baseVersion: item.version, patch }]
        });
        return {
          result: { item, changeset },
          files: [{ kind: "changeset", value: changeset, expectedVersion: 0, action: "create" }],
          audit: { operation: "changeset.create", target: changeset.id, beforeVersion: null, afterVersion: 1, summary: `open ${changeset.id} for ${id}` }
        };
      }
      throw new SpecError("INVALID_TRANSITION", `Cannot update ${id} from ${item.status}`, { id, status: item.status, action: "update" });
    });
  }

  async function transition(id, { action, rationale, evidence = [] } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("transition", [id, { action, rationale, evidence }], options, async () => {
      // Steps 1-2 of the check order: no item read yet.
      if (!Object.hasOwn(ACTIONS, action)) throw invalid("action", "enum", `must be one of: ${Object.keys(ACTIONS).join(", ")}`);
      if (parseId(id)?.prefix === "FIND") throw invalid("id", "pattern", "use resolveFinding");
      if (["approve", "reject", "deprecate"].includes(action) && !isHuman) throw humanApprovalRequired(action, { id });
      if (action === "propose") await requireAgent("propose");
      requireItemId(id);
    }, async (ctx) => {
      const item = await store.readItem(id);
      if ((action === "propose" || action === "rework") && who.kind === "agent" && !isCreator(item)) {
        throw permissionDenied(action, { id, reason: "only the creator may do this" });
      }
      if (!canTransition(item.status, action)) {
        throw new SpecError("INVALID_TRANSITION", `Cannot ${action} ${id} from ${item.status}`, { id, status: item.status, action });
      }
      await loadEvidence(evidence);
      const merged = mergeIds(item.evidence, evidence);
      if (action === "approve" && item.type !== "evidence" && !(await hasUsableEvidence(merged))) {
        throw new SpecError("EVIDENCE_REQUIRED", `Approving ${id} needs at least one evidence item that is not rejected`, { id });
      }
      const moved = applyTransition(item, { action, actor: who, rationale, at: ctx.now });
      const next = validateItem({ ...moved, evidence: merged, version: item.version + 1, history: moved.history.slice(-HISTORY_LIMIT) });
      return {
        result: { item: next },
        files: [{ kind: "item", value: next, expectedVersion: item.version, action: "update" }],
        audit: {
          operation: "item.transition", target: id, beforeVersion: item.version, afterVersion: next.version,
          summary: `${action} ${id}`, details: { action, from: item.status, to: next.status, rationale: rationale ?? null }
        }
      };
    });
  }

  async function addReview(id, { verdict, comment } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("addReview", [id, { verdict, comment }], options, async () => {
      requireItemId(id);
      if (!ITEM_REVIEW_VERDICTS.includes(verdict)) throw invalid("verdict", "enum", `must be one of: ${ITEM_REVIEW_VERDICTS.join(", ")}`);
      checkText(comment, "comment", 2000);
      await requireAgent("review");
    }, async (ctx) => {
      const item = await store.readItem(id);
      const proposedIt = (item.history ?? []).some((entry) => entry.action === "propose" && entry.actor?.id === who.id);
      if (!isHuman && (item.createdBy.id === who.id || proposedIt)) {
        throw new SpecError("SELF_REVIEW_FORBIDDEN", `${who.id} may not review its own work`, { id, actor: who.id });
      }
      if (!isHuman && !["draft", "proposed"].includes(item.status)) {
        throw new SpecError("INVALID_TRANSITION", `Cannot review ${id} at ${item.status}`, { id, status: item.status, action: "review" });
      }
      const review = { reviewer: who, verdict, comment, at: ctx.now, advisory: !isHuman };
      const next = validateItem(nextItem(ctx, item, { reviews: [...(item.reviews ?? []), review] }, "review"));
      return {
        result: { item: next, review },
        files: [{ kind: "item", value: next, expectedVersion: item.version, action: "update" }],
        audit: {
          operation: "item.review", target: id, beforeVersion: item.version, afterVersion: next.version,
          summary: `review ${id}`, details: { verdict }
        }
      };
    });
  }

  // ---------- links (contract §5) ----------

  function linkSource() {
    if (who.kind === "human") return { source: "human", confidence: 1 };
    if (who.kind === "agent") return { source: "inferred", confidence: 0.5 };
    return { source: "reverse-engineered", confidence: 0.5 };
  }

  async function createLink(input, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("createLink", [input], options, () => requireAgent("propose"), async (ctx) => {
      if (!isObject(input)) throw invalid("input", "type", "must be an object");
      const { from, to, type, evidence = [], rationale = "" } = input;
      const { source, confidence } = linkSource();
      const id = ctx.nextId("LINK");
      const draft = {
        id, from, to, type, status: "proposed", source, confidence, evidence, rationale,
        version: 1, createdAt: ctx.now, createdBy: who, updatedAt: ctx.now, updatedBy: who
      };
      validateLink(draft);
      await assertEndpoint(from);
      await assertEndpoint(to);
      await loadEvidence(evidence);
      await assertLinkUnique(draft);
      const approved = isHuman && !isBlank(rationale) && (await hasUsableEvidence(evidence));
      const link = validateLink({ ...draft, status: approved ? "approved" : "proposed" });
      return {
        result: { link },
        files: [{ kind: "link", value: link, expectedVersion: 0, action: "create" }],
        audit: { operation: "link.create", target: id, beforeVersion: null, afterVersion: 1, summary: `link ${from} ${type} ${to}`.slice(0, 300) }
      };
    });
  }

  async function transitionLink(id, { action, rationale, evidence = [] } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("transitionLink", [id, { action, rationale, evidence }], options, async () => {
      if (!Object.hasOwn(LINK_ACTIONS, action)) throw invalid("action", "enum", `must be one of: ${Object.keys(LINK_ACTIONS).join(", ")}`);
      if (parseId(id)?.prefix !== "LINK") throw invalid("id", "pattern", "must be a LINK ID");
      if (!isHuman) throw humanApprovalRequired(action, { id });
    }, async (ctx) => {
      const link = await store.readLink(id);
      if (!LINK_ACTIONS[action].from.includes(link.status)) {
        throw new SpecError("INVALID_TRANSITION", `Cannot ${action} ${id} from ${link.status}`, { id, status: link.status, action });
      }
      await loadEvidence(evidence);
      const merged = mergeIds(link.evidence, evidence);
      if (action === "approve" && !(await hasUsableEvidence(merged))) {
        throw new SpecError("EVIDENCE_REQUIRED", `Approving ${id} needs at least one evidence item that is not rejected`, { id });
      }
      if (isBlank(rationale)) throw new SpecError("RATIONALE_REQUIRED", `${action} needs a rationale`, { id, action });
      const next = validateLink(nextRecord(ctx, link, { status: LINK_ACTIONS[action].to, evidence: merged, rationale }));
      return {
        result: { link: next },
        files: [{ kind: "link", value: next, expectedVersion: link.version, action: "update" }],
        audit: {
          operation: "link.transition", target: id, beforeVersion: link.version, afterVersion: next.version,
          summary: `${action} ${id}`, details: { action }
        }
      };
    });
  }

  async function removeLink(id, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("removeLink", [id], options, async () => {
      if (parseId(id)?.prefix !== "LINK") throw invalid("id", "pattern", "must be a LINK ID");
      await requireAgent("propose");
    }, async () => {
      const link = await store.readLink(id);
      if (!isHuman && !(isCreator(link) && link.status === "proposed")) {
        throw permissionDenied("propose", { id, reason: "agents may remove only their own proposed links" });
      }
      return {
        result: { link },
        files: [{ kind: "link", id, action: "delete" }],
        audit: { operation: "link.remove", target: id, beforeVersion: link.version, afterVersion: null, summary: `remove ${id}` }
      };
    });
  }

  // ---------- change sets (contract §6) ----------

  function versionConflict(target, baseVersion, currentVersion) {
    return new SpecError("VERSION_CONFLICT", `${target} is at version ${currentVersion}, not ${baseVersion}`, { target, baseVersion, currentVersion });
  }

  async function buildChangeset(ctx, input) {
    if (!isObject(input)) throw invalid("input", "type", "must be an object");
    const { title, rationale, operations } = input;
    if (isBlank(rationale)) throw new SpecError("RATIONALE_REQUIRED", "A change set needs a rationale", {});
    const id = ctx.nextId("CS");
    const changeset = validateChangeset({
      id, title, rationale, status: "open", operations, reviews: [], appliedAt: null, appliedBy: null, conflicts: [],
      version: 1, createdAt: ctx.now, createdBy: who, updatedAt: ctx.now, updatedBy: who
    });
    const targets = new Set();
    for (const [index, op] of operations.entries()) {
      const base = `operations[${index}]`;
      if (op.target !== undefined) {
        if (targets.has(op.target)) throw invalid(`${base}.target`, "unique", "a target may appear in one operation only");
        targets.add(op.target);
      }
      if (op.op === "create") {
        checkNewItemInput(op.item, `${base}.item`);
        newItemRecord(ctx, op.item, {
          id: formatId(PREFIXES[op.item.type], 1), status: "approved", source: "human", confidence: 1, history: []
        });
        await loadEvidence(op.item.evidence, `${base}.item.evidence`);
      } else if (op.op === "update" || op.op === "deprecate") {
        const item = await store.readItem(op.target);
        if (item.version !== op.baseVersion) throw versionConflict(op.target, op.baseVersion, item.version);
        const allowed = op.op === "update" ? ["approved", "draft", "proposed"] : ["approved"];
        if (!allowed.includes(item.status)) {
          throw new SpecError("INVALID_TRANSITION", `Cannot ${op.op} ${op.target} from ${item.status}`, { id: op.target, status: item.status, action: op.op });
        }
        if (op.op === "update") {
          checkPatch(item, op.patch, `${base}.patch`);
          const merged = validateItem({ ...item, ...op.patch });
          await checkPatchReferences(merged, op.patch);
        }
      } else if (op.op === "link") {
        await loadEvidence(op.link.evidence, `${base}.link.evidence`);
      } else if (op.op === "unlink") {
        const link = await store.readLink(op.target);
        if (link.version !== op.baseVersion) throw versionConflict(op.target, op.baseVersion, link.version);
      }
    }
    return changeset;
  }

  async function createChangeset(input, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("createChangeset", [input], options, () => requireAgent("propose"), async (ctx) => {
      const changeset = await buildChangeset(ctx, input);
      return {
        result: { changeset },
        files: [{ kind: "changeset", value: changeset, expectedVersion: 0, action: "create" }],
        audit: { operation: "changeset.create", target: changeset.id, beforeVersion: null, afterVersion: 1, summary: `open ${changeset.id}` }
      };
    });
  }

  async function reviewChangeset(id, { verdict, comment } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("reviewChangeset", [id, { verdict, comment }], options, async () => {
      if (parseId(id)?.prefix !== "CS") throw invalid("id", "pattern", "must be a CS ID");
      if (!CHANGESET_REVIEW_VERDICTS.includes(verdict)) throw invalid("verdict", "enum", `must be one of: ${CHANGESET_REVIEW_VERDICTS.join(", ")}`);
      if (comment !== undefined && (typeof comment !== "string" || comment.length > 2000)) throw invalid("comment", "maxLength", "must be a string of at most 2000 characters");
      if (verdict !== "reject") checkText(comment, "comment", 2000);
      await requireAgent("review");
      if (verdict === "reject" && !isHuman) throw humanApprovalRequired("reject", { id });
    }, async (ctx) => {
      const changeset = await store.readChangeset(id);
      if (changeset.status !== "open") {
        throw new SpecError("INVALID_TRANSITION", `Cannot review ${id} at ${changeset.status}`, { id, status: changeset.status, action: "review" });
      }
      if (!isHuman && changeset.createdBy.id === who.id) {
        throw new SpecError("SELF_REVIEW_FORBIDDEN", `${who.id} may not review its own change set`, { id, actor: who.id });
      }
      if (verdict === "reject" && isBlank(comment)) throw new SpecError("RATIONALE_REQUIRED", "Rejecting a change set needs a comment", { id });
      const review = { reviewer: who, verdict, comment, at: ctx.now, advisory: !isHuman };
      const changes = { reviews: [...(changeset.reviews ?? []), review] };
      if (verdict === "reject") changes.status = "rejected";
      const next = validateChangeset(nextRecord(ctx, changeset, changes));
      return {
        result: { changeset: next, review },
        files: [{ kind: "changeset", value: next, expectedVersion: changeset.version, action: "update" }],
        audit: {
          operation: "changeset.review", target: id, beforeVersion: changeset.version, afterVersion: next.version,
          summary: `${verdict} ${id}`, details: { verdict }
        }
      };
    });
  }

  async function currentVersionOf(op) {
    const record = op.op === "unlink" ? await findLink(op.target) : await findItem(op.target);
    return record?.version ?? null;
  }

  async function requireOperationEvidence(ids, index) {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new SpecError("EVIDENCE_REQUIRED", `Operation ${index} needs evidence`, { operation: index });
    }
    await loadEvidence(ids, `operations[${index}].evidence`);
    if (!(await hasUsableEvidence(ids))) {
      throw new SpecError("EVIDENCE_REQUIRED", `Operation ${index} needs evidence that is not rejected`, { operation: index });
    }
  }

  async function applyChangeset(id, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("applyChangeset", [id], options, async () => {
      if (parseId(id)?.prefix !== "CS") throw invalid("id", "pattern", "must be a CS ID");
      if (!isHuman) throw humanApprovalRequired("apply", { id });
    }, async (ctx) => {
      const changeset = await store.readChangeset(id);
      if (changeset.status !== "open") {
        throw new SpecError("INVALID_TRANSITION", `Cannot apply ${id} at ${changeset.status}`, { id, status: changeset.status, action: "apply" });
      }
      const conflicts = [];
      for (const op of changeset.operations) {
        if (op.target === undefined) continue;
        const currentVersion = await currentVersionOf(op);
        if (currentVersion !== op.baseVersion) conflicts.push({ target: op.target, baseVersion: op.baseVersion, currentVersion });
      }
      if (conflicts.length > 0) {
        const conflicted = validateChangeset(nextRecord(ctx, changeset, { status: "conflicted", conflicts }));
        return {
          result: { changeset: conflicted },
          files: [{ kind: "changeset", value: conflicted, expectedVersion: changeset.version, action: "update" }],
          audit: {
            operation: "changeset.apply", target: id, beforeVersion: changeset.version, afterVersion: conflicted.version,
            summary: `apply ${id} conflicted`, details: { outcome: "conflicted", conflicts }
          },
          error: new SpecError("VERSION_CONFLICT", `${id} is out of date`, { id, conflicts })
        };
      }
      for (const [index, op] of changeset.operations.entries()) {
        if (op.op === "create") await requireOperationEvidence(op.item.evidence, index);
        if (op.op === "link") await requireOperationEvidence(op.link.evidence, index);
        if (op.op === "update") validateItem({ ...(await store.readItem(op.target)), ...op.patch });
      }
      const source = changeset.createdBy.kind === "human" ? "human" : "inferred";
      const confidence = source === "human" ? 1 : 0.5;
      const applyEntry = { changeset: id };
      const created = [];
      const updated = [];
      const removed = [];
      const files = [];
      const createdItems = new Map();
      const createdLinks = [];
      for (const op of changeset.operations) {
        if (op.op === "create") {
          const itemId = ctx.nextId(PREFIXES[op.item.type]);
          const item = newItemRecord(ctx, op.item, {
            id: itemId, status: "approved", source, confidence,
            history: [historyEntry(ctx, "changeset-apply", 1, applyEntry)],
            reviews: [{ reviewer: who, verdict: "approve", comment: changeset.rationale, at: ctx.now, advisory: false }]
          });
          await assertApiUnique(item, createdItems);
          createdItems.set(itemId, item);
          created.push(itemId);
          files.push({ kind: "item", value: item, expectedVersion: 0, action: "create" });
        } else if (op.op === "update" || op.op === "deprecate") {
          const item = await store.readItem(op.target);
          const changes = op.op === "update" ? op.patch : { status: "deprecated" };
          const next = validateItem(nextItem(ctx, item, changes, "changeset-apply", {
            ...applyEntry, note: op.op === "deprecate" ? `deprecate: ${op.reason}` : undefined
          }));
          if (op.op === "update") await assertApiUnique(next, createdItems);
          updated.push(op.target);
          files.push({ kind: "item", value: next, expectedVersion: item.version, action: "update" });
        } else if (op.op === "link") {
          const { from, to, type, evidence = [], rationale } = op.link;
          await assertEndpoint(from, createdItems);
          await assertEndpoint(to, createdItems);
          await assertLinkUnique({ from, to, type }, createdLinks);
          const linkId = ctx.nextId("LINK");
          const link = validateLink({
            id: linkId, from, to, type, status: "approved", source, confidence, evidence,
            rationale: isBlank(rationale) ? changeset.rationale : rationale,
            version: 1, createdAt: ctx.now, createdBy: who, updatedAt: ctx.now, updatedBy: who
          });
          createdLinks.push(link);
          created.push(linkId);
          files.push({ kind: "link", value: link, expectedVersion: 0, action: "create" });
        } else if (op.op === "unlink") {
          removed.push(op.target);
          files.push({ kind: "link", id: op.target, action: "delete" });
        }
      }
      const applied = validateChangeset(nextRecord(ctx, changeset, { status: "applied", appliedAt: ctx.now, appliedBy: who }));
      files.push({ kind: "changeset", value: applied, expectedVersion: changeset.version, action: "update" });
      return {
        result: { changeset: applied, created, updated, removed },
        files,
        audit: {
          operation: "changeset.apply", target: id, beforeVersion: changeset.version, afterVersion: applied.version,
          summary: `apply ${id}`, details: { outcome: "applied", created, updated, removed }
        }
      };
    });
  }

  // ---------- clarifications (contract §7) ----------

  async function createClarification({ target, question, tags = [] } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("createClarification", [{ target, question, tags }], options, async () => {
      if (!isItemId(target)) throw invalid("target", "pattern", "must be an item ID");
      checkText(question, "question", 2000);
      await requireAgent("propose");
    }, async (ctx) => {
      await store.readItem(target);
      const { source, confidence } = sourceAndConfidence({});
      const id = ctx.nextId("CLAR");
      const item = validateItem({
        id, type: "clarification", title: clarificationTitle(question), statement: question, question, target,
        answer: null, state: "open", answeredBy: null, answeredAt: null,
        status: initialStatus({ source, actor: who }), source, confidence, version: 1, tags, evidence: [], reviews: [],
        history: [historyEntry(ctx, "create", 1)],
        createdAt: ctx.now, createdBy: who, updatedAt: ctx.now, updatedBy: who
      });
      return {
        result: { item },
        files: [{ kind: "item", value: item, expectedVersion: 0, action: "create" }],
        audit: { operation: "item.create", target: id, beforeVersion: null, afterVersion: 1, summary: `ask ${id} on ${target}` }
      };
    });
  }

  async function answerClarification(id, { answer } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("answerClarification", [id, { answer }], options, async () => {
      if (!isHuman) throw permissionDenied("answer", { id });
      if (parseId(id)?.prefix !== "CLAR") throw invalid("id", "pattern", "must be a CLAR ID");
      checkText(answer, "answer", 2000);
    }, async (ctx) => {
      const item = await store.readItem(id);
      if (item.state !== "open") {
        throw new SpecError("INVALID_TRANSITION", `Cannot answer ${id} at ${item.state}`, { id, status: item.state, action: "answer" });
      }
      const next = validateItem(nextItem(ctx, item, { answer, state: "answered", answeredBy: who, answeredAt: ctx.now }, "update"));
      return {
        result: { item: next },
        files: [{ kind: "item", value: next, expectedVersion: item.version, action: "update" }],
        audit: { operation: "clarification.answer", target: id, beforeVersion: item.version, afterVersion: next.version, summary: `answer ${id}` }
      };
    });
  }

  // ---------- evidence (contract §8) ----------

  async function locateLines(ctx, { path, startLine, endLine }) {
    const { absolute, relative } = await resolveInsideRoot(root, path, { mustExist: true });
    const info = await stat(absolute);
    if (!info.isFile()) throw invalid("locator.path", "type", "must name a file");
    const limit = ctx.project.settings?.scan?.maxFileBytes ?? 512000;
    if (info.size > limit) throw new SpecError("PAYLOAD_TOO_LARGE", `${relative} is larger than ${limit} bytes`, { path: relative, size: info.size, limit });
    const text = (await readFile(absolute, "utf8")).replace(/\r\n/g, "\n");
    const lines = text.split("\n");
    if (lines.length > 1 && lines.at(-1) === "") lines.pop();
    if (!Number.isInteger(startLine) || startLine < 1) throw invalid("startLine", "min", "must be an integer >= 1");
    if (!Number.isInteger(endLine) || endLine < startLine) throw invalid("endLine", "min", "must be an integer >= startLine");
    if (endLine > lines.length) throw invalid("endLine", "max", `must be at most ${lines.length}`);
    const located = lines.slice(startLine - 1, endLine).join("\n");
    return { relative, located, contentHash: lineRangeHash(text, startLine, endLine) };
  }

  function evidenceSource(kind) {
    if (kind === "llm") return { source: "inferred", confidence: 0.6, status: "proposed" };
    if (who.kind === "human") return { source: "human", confidence: 1, status: "approved" };
    if (who.kind === "agent") return { source: "inferred", confidence: 0.5, status: "proposed" };
    return { source: "reverse-engineered", confidence: 0.5, status: "proposed" };
  }

  function evidenceRecord(ctx, { id, kind, locator, excerpt, contentHash }) {
    const { source, confidence, status } = evidenceSource(kind);
    const title = (locator.path
      ? `${kind}: ${locator.path}:${locator.startLine ?? ""}-${locator.endLine ?? ""}`
      : `${kind}: ${excerpt.slice(0, 60)}`).slice(0, 200);
    const item = {
      id, type: "evidence", title, statement: excerpt.trim() ? excerpt : title, status, source, confidence, version: 1,
      tags: [], evidence: [], reviews: [], history: [historyEntry(ctx, "create", 1)],
      kind, locator, excerpt, capturedAt: ctx.now,
      createdAt: ctx.now, createdBy: who, updatedAt: ctx.now, updatedBy: who
    };
    if (contentHash) item.contentHash = contentHash;
    return validateItem(item);
  }

  // Steps 1-7 of contract §8 for code, test and doc evidence. No lock, no audit; engines reuse it.
  async function captureEvidence(ctx, { kind, path, startLine, endLine, symbol }) {
    if (!FILE_EVIDENCE_KINDS.includes(kind)) throw invalid("kind", "enum", `must be one of: ${FILE_EVIDENCE_KINDS.join(", ")}`);
    for (const [key, value] of Object.entries({ path, startLine, endLine })) {
      if (value === undefined || value === null) throw invalid(`locator.${key}`, "required", "is required");
    }
    const { relative, located, contentHash } = await locateLines(ctx, { path, startLine, endLine });
    const existing = (await store.listItems({ type: "evidence" })).find((item) =>
      item.kind === kind && item.status !== "rejected" && item.contentHash === contentHash &&
      item.locator?.path === relative && item.locator?.startLine === startLine && item.locator?.endLine === endLine);
    if (existing) return { item: existing, deduplicated: true };
    const locator = { path: relative, startLine, endLine };
    if (symbol !== undefined) locator.symbol = symbol;
    const excerpt = redactSecrets(located).slice(0, EXCERPT_LIMIT);
    return { item: evidenceRecord(ctx, { id: ctx.nextId("EVD"), kind, locator, excerpt, contentHash }), deduplicated: false };
  }

  async function noteEvidence(ctx, { kind, locator = {}, excerpt }) {
    checkText(excerpt, "excerpt", 2000);
    if (!isObject(locator)) throw invalid("locator", "type", "must be an object");
    if (locator.url !== undefined && (typeof locator.url !== "string" || !/^https?:\/\//i.test(locator.url))) {
      throw invalid("locator.url", "pattern", "must start with http:// or https://");
    }
    const stored = { ...locator };
    let contentHash;
    if (locator.path !== undefined) {
      const located = await locateLines(ctx, locator);
      stored.path = located.relative;
      contentHash = located.contentHash;
    }
    const redacted = redactSecrets(excerpt).slice(0, EXCERPT_LIMIT);
    return evidenceRecord(ctx, { id: ctx.nextId("EVD"), kind, locator: stored, excerpt: redacted, contentHash });
  }

  async function addEvidence(input, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("addEvidence", [input], options, async () => {
      if (!isObject(input)) throw invalid("input", "type", "must be an object");
      if (!EVIDENCE_KINDS.includes(input.kind)) throw invalid("kind", "enum", `must be one of: ${EVIDENCE_KINDS.join(", ")}`);
      await requireAgent("propose");
      if (input.kind === "human-note" && !isHuman) throw permissionDenied("human-note");
      if (input.model !== undefined && (input.kind !== "llm" || typeof input.model !== "string" || input.model.length < 1 || input.model.length > 100)) {
        throw invalid("model", "type", "is a 1-100 character string, for llm evidence only");
      }
      if (input.attachTo !== undefined) requireItemId(input.attachTo);
    }, async (ctx) => {
      const { kind, locator = {}, excerpt, attachTo } = input;
      let item;
      let deduplicated = false;
      if (FILE_EVIDENCE_KINDS.includes(kind)) {
        if (!isObject(locator)) throw invalid("locator", "type", "must be an object");
        ({ item, deduplicated } = await captureEvidence(ctx, { kind, ...locator }));
      } else {
        item = await noteEvidence(ctx, { kind, locator, excerpt });
      }
      const files = deduplicated ? [] : [{ kind: "item", value: item, expectedVersion: 0, action: "create" }];
      if (attachTo !== undefined) {
        const target = await store.readItem(attachTo);
        if (!["draft", "proposed"].includes(target.status)) {
          throw new SpecError("INVALID_TRANSITION", `Cannot attach evidence to ${attachTo} at ${target.status}`, {
            id: attachTo, status: target.status, action: "attach-evidence"
          });
        }
        if (!isHuman && !isCreator(target)) throw permissionDenied("propose", { id: attachTo, reason: "agents may attach only to their own items" });
        if (!(target.evidence ?? []).includes(item.id)) {
          const next = validateItem(nextItem(ctx, target, { evidence: [...(target.evidence ?? []), item.id] }, "update"));
          files.push({ kind: "item", value: next, expectedVersion: target.version, action: "update" });
        }
      }
      if (files.length === 0) return { result: { item, deduplicated }, files };
      const details = { kind };
      if (input.model !== undefined) details.model = input.model;
      if (attachTo !== undefined) details.attachTo = attachTo;
      return {
        result: { item, deduplicated },
        files,
        audit: {
          operation: "evidence.add", target: item.id, beforeVersion: deduplicated ? item.version : null,
          afterVersion: item.version, summary: `add ${item.id}`, details
        }
      };
    });
  }

  // ---------- review and findings (spec 012, data-model.md §4-§10) ----------

  const severityRank = (severity) => SEVERITIES.indexOf(severity);
  const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function checkStringList(value, path, max) {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw invalid(path, "type", "must be an array of strings");
    if (value.length > max) throw invalid(path, "max", `must have at most ${max} entries`);
    for (const [index, entry] of value.entries()) {
      if (typeof entry !== "string" || entry.length === 0) throw invalid(`${path}[${index}]`, "type", "must be a non-empty string");
    }
    return value;
  }

  function findingSummary(item) {
    return {
      id: item.id, category: item.category, severity: item.severity, targets: item.targets, detector: item.detector,
      title: item.title, statement: item.statement, suggestedFix: item.suggestedFix, evidence: item.evidence, state: item.state
    };
  }

  async function readRequirementDoc(ctx, path) {
    const { absolute, relative } = await resolveInsideRoot(root, path, { mustExist: true });
    const info = await stat(absolute);
    if (!info.isFile()) throw invalid("paths", "type", `${relative} is not a file`);
    const limit = ctx.project.settings?.scan?.maxFileBytes ?? 512000;
    if (info.size > limit) throw new SpecError("PAYLOAD_TOO_LARGE", `${relative} is larger than ${limit} bytes`, { path: relative, size: info.size, limit });
    return { path: relative, ...parseRequirementDoc(await readFile(absolute, "utf8"), relative) };
  }

  function llmReplyElements(data) {
    const text = data?.message?.content ?? data?.output ?? data?.text;
    if (typeof text !== "string") return null;
    const start = text.indexOf("[");
    const end = text.lastIndexOf("]");
    if (start < 0 || end < start) return null;
    try {
      const value = JSON.parse(text.slice(start, end + 1));
      return Array.isArray(value) ? value : null;
    } catch {
      return null;
    }
  }

  const validLlmElement = (element) => isObject(element) && LLM_CATEGORIES.includes(element.category) &&
    SEVERITIES.includes(element.severity) && typeof element.message === "string" && element.message.trim() !== "" &&
    typeof element.suggestedFix === "string" && element.suggestedFix.trim() !== "";

  // One `llm` evidence record per finding; reuses a stored one with the same title and excerpt.
  async function llmEvidence(ctx, target, message, files) {
    const excerpt = redactSecrets(message).slice(0, EXCERPT_LIMIT);
    const title = `LLM review of ${target}`.slice(0, 200);
    const pending = files.find((entry) => entry.value.type === "evidence" && entry.value.kind === "llm" &&
      entry.value.title === title && entry.value.excerpt === excerpt);
    if (pending) return pending.value.id;
    const stored = (await store.listItems({ type: "evidence" })).find((item) =>
      item.kind === "llm" && item.status !== "rejected" && item.title === title && item.excerpt === excerpt);
    if (stored) return stored.id;
    const item = validateItem({ ...evidenceRecord(ctx, { id: ctx.nextId("EVD"), kind: "llm", locator: {}, excerpt }), title });
    files.push({ kind: "item", value: item, expectedVersion: 0, action: "create" });
    return item.id;
  }

  // Data model §8. Throws PROVIDER_UNAVAILABLE before any write when no provider is usable.
  async function llmPass(ctx, subjects, diagnostics, files) {
    let router;
    try {
      router = createProviderRouter(ctx.project.settings?.llm, fetchImpl ? { fetchImpl } : {});
    } catch {
      throw new SpecError("PROVIDER_UNAVAILABLE", "No usable LLM provider in project settings.llm", { reason: "not-configured" });
    }
    const sorted = [...subjects].sort((a, b) => compareText(a.target, b.target));
    if (sorted.length > LLM_TARGET_LIMIT) {
      diagnostics.push({ code: "llm-target-limit", limit: LLM_TARGET_LIMIT, message: `Only the first ${LLM_TARGET_LIMIT} targets were sent` });
    }
    const drafts = [];
    const failures = [];
    let provider = null;
    for (const [position, subject] of sorted.slice(0, LLM_TARGET_LIMIT).entries()) {
      const prompt = [
        "You review software requirements. Return only a JSON array.",
        'Each element: {"category": "ambiguity"|"incompleteness"|"contradiction"|"duplicate",',
        '"severity": "info"|"low"|"medium", "message": string, "suggestedFix": string}.',
        "Return [] if there is no problem.",
        `Requirement ${subject.target}:`,
        redactSecrets(subject.text)
      ].join("\n");
      let reply;
      try {
        reply = await router.complete({ prompt, maxTokens: 800 });
      } catch (error) {
        const failed = Array.isArray(error?.failures) ? error.failures : [{ reason: "Provider failed" }];
        if (position === 0) throw new SpecError("PROVIDER_UNAVAILABLE", "Every configured LLM provider failed", { failures: failed });
        failures.push(...failed);
        diagnostics.push({ code: "llm-target-failed", target: subject.target, message: "Every provider failed for this target" });
        continue;
      }
      provider ??= { providerId: reply.providerId, model: reply.model };
      failures.push(...(reply.failures ?? []));
      const elements = llmReplyElements(reply.result);
      if (!elements) {
        diagnostics.push({ code: "llm-invalid-output", target: subject.target, message: "The reply has no JSON array" });
        continue;
      }
      let kept = 0;
      for (const [index, element] of elements.entries()) {
        if (!validLlmElement(element)) {
          diagnostics.push({ code: "llm-invalid-output", target: subject.target, index, message: "Element has a missing or bad field" });
          continue;
        }
        if (kept >= LLM_PER_TARGET) break;
        kept += 1;
        const message = redactSecrets(element.message.trim()).slice(0, 2000);
        drafts.push({
          detector: `llm.${element.category}`, category: element.category,
          severity: severityRank(element.severity) > severityRank("medium") ? "medium" : element.severity,
          targets: [subject.target], message, suggestedFix: redactSecrets(element.suggestedFix.trim()).slice(0, 2000),
          confidence: 0.6, evidence: [await llmEvidence(ctx, subject.target, message, files)]
        });
      }
    }
    return { drafts, info: { providerId: provider?.providerId ?? null, model: provider?.model ?? null, findings: drafts.length, failures } };
  }

  async function reviewSpec(input = {}, rawOptions) {
    const options = readOptions(rawOptions);
    const body = input ?? {};
    return mutate("reviewSpec", [body], options, async () => {
      if (!isObject(body)) throw invalid("input", "type", "must be an object");
      checkStringList(body.paths, "paths", 200);
      checkStringList(body.ids, "ids", 1000);
      for (const [index, id] of (body.ids ?? []).entries()) if (!isItemId(id)) throw invalid(`ids[${index}]`, "pattern", "must be an item ID");
      if (body.llm !== undefined && typeof body.llm !== "boolean") throw invalid("llm", "type", "must be a boolean");
      await requireAgent("propose");
    }, async (ctx) => {
      const ids = [...new Set(body.ids ?? [])];
      const llm = body.llm === true;
      const diagnostics = [];
      const sections = [];
      const paths = [];
      for (const path of body.paths ?? []) {
        const doc = await readRequirementDoc(ctx, path);
        if (paths.includes(doc.path)) continue;
        paths.push(doc.path);
        sections.push(...doc.sections);
        diagnostics.push(...doc.diagnostics);
      }
      const allItems = await store.listItems();
      const links = await store.listLinks();
      const byId = new Map(allItems.map((item) => [item.id, item]));
      for (const id of ids) if (!byId.has(id)) throw new SpecError("NOT_FOUND", `No item ${id}`, { id });
      const wholeStore = paths.length === 0 && ids.length === 0;
      const items = (wholeStore
        ? allItems.filter((item) => REVIEWED_TYPES.includes(item.type) || item.type === "clarification")
        : ids.map((id) => byId.get(id))
      ).filter((item) => !HIDDEN_FROM_SEARCH.includes(item.status));

      const engine = runDetectors({ items, sections, allItems, links });
      diagnostics.push(...engine.diagnostics);
      const drafts = engine.drafts;
      const files = [];
      const detectors = DETECTORS.map((entry) => entry.id);
      let llmInfo = null;
      if (llm) {
        const subjects = [
          ...sections.map((section) => ({ target: section.target, text: section.text })),
          ...items.map((item) => ({ target: item.id, text: itemText(item) }))
        ];
        const pass = await llmPass(ctx, subjects, diagnostics, files);
        drafts.push(...pass.drafts);
        llmInfo = pass.info;
        detectors.push(...LLM_CATEGORIES.map((category) => `llm.${category}`));
      }

      const sectionByTarget = new Map(sections.map((section) => [section.target, section]));
      const evidenceByTarget = new Map();
      for (const draft of drafts) {
        for (const target of draft.targets) {
          const section = sectionByTarget.get(target);
          if (!section) continue;
          if (!evidenceByTarget.has(target)) {
            const { item, deduplicated } = await ctx.captureEvidence({
              kind: "doc", path: section.path, startLine: section.startLine, endLine: section.endLine
            });
            if (!deduplicated) files.push({ kind: "item", value: item, expectedVersion: 0, action: "create" });
            evidenceByTarget.set(target, item.id);
          }
          draft.evidence = mergeIds(draft.evidence, [evidenceByTarget.get(target)]);
        }
      }

      const scopeTargets = wholeStore ? null : [...sections.map((section) => section.target), ...items.map((item) => item.id)];
      const recorded = await recordFindings(ctx, drafts, { scope: { detectors, targets: scopeTargets }, dryRun: options.dryRun });
      files.push(...recorded.files);

      const findings = recorded.findings
        .map(({ item, change }) => ({ ...findingSummary(item), change }))
        .sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || compareText(a.targets[0], b.targets[0]) ||
          compareText(a.detector, b.detector) || compareIds(a.id, b.id));
      const bySeverity = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]));
      for (const finding of findings) bySeverity[finding.severity] += 1;
      const scoreTargetIds = [
        ...sections.map((section) => section.target),
        ...items.filter((item) => REVIEWED_TYPES.includes(item.type)).map((item) => item.id)
      ];
      const created = recorded.findings.filter((entry) => entry.change === "created").map((entry) => entry.item.id);
      const updated = [
        ...recorded.findings.filter((entry) => entry.change === "updated" || entry.change === "reopened").map((entry) => entry.item.id),
        ...recorded.resolved.map((item) => item.id)
      ];
      const result = {
        scope: { paths, ids, itemCount: items.length, docSectionCount: sections.length },
        findings,
        counts: {
          created: recorded.created, updated: recorded.updated, reopened: recorded.reopened, unchanged: recorded.unchanged,
          suppressed: recorded.suppressed, autoResolved: recorded.autoResolved,
          bySeverity, byCategory: countBy(findings, (finding) => finding.category)
        },
        scores: scoreTargets({ targets: scoreTargetIds, drafts: findings, allItems, links }),
        diagnostics,
        llm: llmInfo
      };
      const writes = files.length > 0 || ctx.projectChanged();
      return {
        result,
        files,
        cache: [{ name: FINDINGS_INDEX, value: recorded.index }],
        audit: writes ? {
          operation: "review.run", target: "*", beforeVersion: null, afterVersion: null,
          summary: `review: ${created.length} created, ${updated.length - recorded.autoResolved} updated, ${recorded.autoResolved} auto-resolved`,
          details: { created, updated }
        } : null
      };
    });
  }

  async function listFindings({ state = "open", severity, category, target, limit = 50, cursor } = {}) {
    await requireRead();
    if (!FINDING_LIST_STATES.includes(state)) throw invalid("state", "enum", `must be one of: ${FINDING_LIST_STATES.join(", ")}`);
    if (severity !== undefined && !SEVERITIES.includes(severity)) throw invalid("severity", "enum", `must be one of: ${SEVERITIES.join(", ")}`);
    if (category !== undefined && !CATEGORIES.includes(category)) throw invalid("category", "enum", `must be one of: ${CATEGORIES.join(", ")}`);
    if (target !== undefined && (typeof target !== "string" || target.length === 0)) throw invalid("target", "type", "must be a non-empty string");
    checkLimit(limit, "limit", 200);
    if (cursor !== undefined && cursor !== null && parseId(cursor)?.prefix !== "FIND") throw invalid("cursor", "pattern", "must be a FIND ID");
    const filtered = (await store.listItems({ type: "finding" }))
      .filter((item) => state === "all" || item.state === state)
      .filter((item) => severity === undefined || severityRank(item.severity) >= severityRank(severity))
      .filter((item) => category === undefined || item.category === category)
      .filter((item) => target === undefined || item.targets.includes(target))
      .sort((a, b) => compareIds(a.id, b.id));
    const counts = Object.fromEntries(SEVERITIES.map((level) => [level, 0]));
    for (const item of filtered) counts[item.severity] += 1;
    const rest = cursor ? filtered.filter((item) => compareIds(item.id, cursor) > 0) : filtered;
    const page = rest.slice(0, limit);
    return {
      findings: page.map((item) => ({
        ...findingSummary(item), resolution: item.resolution, resolutionRationale: item.resolutionRationale, updatedAt: item.updatedAt
      })),
      counts,
      nextCursor: rest.length > limit ? page.at(-1).id : null
    };
  }

  async function resolveFinding(id, { resolution, rationale } = {}, rawOptions) {
    const options = readOptions(rawOptions);
    return mutate("resolveFinding", [id, { resolution, rationale }], options, async () => {
      if (parseId(id)?.prefix !== "FIND") throw invalid("id", "pattern", "must be a FIND ID");
    }, async (ctx) => {
      const item = await store.readItem(id);
      if (!RESOLUTIONS.includes(resolution)) throw invalid("resolution", "enum", `must be one of: ${RESOLUTIONS.join(", ")}`);
      // Every manual resolution needs a human (owner decision D-38). Review runs still close findings as fixed.
      if (!isHuman) throw humanApprovalRequired(resolution, { id });
      if (item.state !== "open") {
        throw new SpecError("INVALID_TRANSITION", `Cannot resolve ${id} at ${item.state}`, { id, state: item.state, action: "resolve" });
      }
      const reason = typeof rationale === "string" ? rationale.trim() : "";
      if (reason.length < 1 || reason.length > 2000) {
        throw new SpecError("RATIONALE_REQUIRED", "Resolving a finding needs a rationale of 1-2000 characters", { id });
      }
      const next = validateItem(nextItem(ctx, item, { state: "resolved", resolution, resolutionRationale: reason }, "resolve", { note: resolution }));
      return {
        result: { item: next },
        files: [{ kind: "item", value: next, expectedVersion: item.version, action: "update" }],
        audit: {
          operation: "finding.resolve", target: id, beforeVersion: item.version, afterVersion: next.version,
          summary: redactSecrets(reason).slice(0, 300), details: { resolution }
        }
      };
    });
  }

  // ---------- brownfield candidates (spec 013, data-model.md §3-§8) ----------

  async function checkReverseInput(body) {
    if (!isObject(body)) throw invalid("input", "type", "must be an object");
    const { paths = [], kinds = [...REVERSE_KINDS] } = body;
    if (!Array.isArray(paths)) throw invalid("paths", "type", "must be an array of paths");
    if (paths.length > 100) throw invalid("paths", "max", "must have at most 100 entries");
    const relativePaths = [];
    let wholeRepository = false;
    for (const [index, path] of paths.entries()) {
      if (typeof path !== "string" || path.length === 0) throw invalid(`paths[${index}]`, "type", "must be a non-empty string");
      const { relative } = await resolveInsideRoot(root, path, { mustExist: true });
      if (relative === "") wholeRepository = true;
      else if (!relativePaths.includes(relative)) relativePaths.push(relative);
    }
    return { paths: wholeRepository ? [] : relativePaths, kinds: checkReverseKinds(kinds) };
  }

  function checkReverseKinds(kinds) {
    if (!Array.isArray(kinds)) throw invalid("kinds", "type", "must be an array");
    if (kinds.length < 1) throw invalid("kinds", "min", `must name at least one of: ${REVERSE_KINDS.join(", ")}`);
    for (const [index, kind] of kinds.entries()) {
      if (!REVERSE_KINDS.includes(kind)) throw invalid(`kinds[${index}]`, "enum", `must be one of: ${REVERSE_KINDS.join(", ")}`);
      if (kinds.indexOf(kind) !== index) throw invalid(`kinds[${index}]`, "unique", "must not repeat a kind");
    }
    return kinds;
  }

  // Facts from files over the project's size limit are dropped: captureEvidence would refuse them.
  function factsWithinLimit(facts, limit) {
    const oversize = new Set(facts.scan.files.filter((file) => file.bytes > limit).map((file) => file.path));
    if (oversize.size === 0) return facts;
    const keep = (fact) => !oversize.has(fact.file);
    return {
      ...facts, symbols: facts.symbols.filter(keep), routes: facts.routes.filter(keep), tests: facts.tests.filter(keep),
      guards: (facts.guards ?? []).filter(keep)
    };
  }

  async function reverse(input = {}, rawOptions) {
    const options = readOptions(rawOptions);
    const body = input ?? {};
    let scope;
    return mutate("reverse", [body], options, async () => {
      scope = await checkReverseInput(body);
      await requireAgent("propose");
    }, async (ctx) => {
      const provider = evidenceProvider ?? new BabelEvidenceProvider({ root });
      const limit = ctx.project.settings?.scan?.maxFileBytes ?? 512000;
      const facts = factsWithinLimit(await provider.scan({ paths: scope.paths }), limit);
      const contents = new Map((facts.scan?.files ?? []).map((file) => [file.path, file.content]));
      const readLines = (path) => String(contents.get(path) ?? "").replace(/\r\n/g, "\n").split("\n");
      const records = [...(await store.listItems()), ...(await store.listLinks())];
      const plan = planCandidates({ facts, kinds: scope.kinds, items: records, readLines });

      const files = [];
      const candidates = [];
      const evidence = [];
      const newEvidence = [];
      const links = [];
      const captured = new Map();
      const stamp = { createdAt: ctx.now, createdBy: SYSTEM_ACTOR, updatedAt: ctx.now, updatedBy: SYSTEM_ACTOR };
      for (const draft of plan.drafts) {
        const where = draft.evidence;
        const evidenceKey = [where.kind, where.path, where.startLine, where.endLine].join("\u0000");
        let evidenceId = captured.get(evidenceKey);
        if (!evidenceId) {
          const { item: evidenceItem, deduplicated } = await ctx.captureEvidence(where);
          evidenceId = evidenceItem.id;
          captured.set(evidenceKey, evidenceId);
          evidence.push({ id: evidenceId, deduplicated });
          if (!deduplicated) {
            newEvidence.push(evidenceId);
            files.push({ kind: "item", value: evidenceItem, expectedVersion: 0, action: "create" });
          }
        }
        const id = ctx.nextId(PREFIXES[draft.item.type]);
        const item = validateItem({
          ...draft.item, id, status: "proposed", source: "reverse-engineered", version: 1, evidence: [evidenceId],
          reviews: [], history: [{ action: "create", actor: SYSTEM_ACTOR, at: ctx.now, version: 1, changeset: null }], ...stamp
        });
        files.push({ kind: "item", value: item, expectedVersion: 0, action: "create" });
        let linkId = null;
        if (draft.link) {
          linkId = ctx.nextId("LINK");
          const link = validateLink({
            id: linkId, from: id, to: draft.link.to, type: draft.link.type, status: "proposed", source: "reverse-engineered",
            confidence: draft.link.confidence, evidence: [evidenceId],
            rationale: `Reverse-engineered from ${draft.source.file}:${draft.source.line}`, version: 1, ...stamp
          });
          files.push({ kind: "link", value: link, expectedVersion: 0, action: "create" });
          links.push(linkId);
        }
        candidates.push({ id, type: item.type, key: draft.key, confidence: item.confidence, linkId, rejectedBefore: draft.rejectedBefore });
      }

      const result = { candidates, evidence, links, skipped: plan.skipped };
      if (candidates.length === 0) return { result, files: [] };
      const created = candidates.map((candidate) => candidate.id);
      return {
        result,
        files,
        audit: {
          operation: "reverse.run", target: "*", beforeVersion: null, afterVersion: null,
          summary: `reverse: ${created.length} created, ${plan.skipped.length} skipped`,
          details: { created, evidence: newEvidence, links }
        }
      };
    });
  }

  // ---------- spec vs code (spec 014, data-model.md) ----------

  // Code facts for compare and impact (spec 016). With the default provider the scan goes through the scan cache:
  // unchanged files are neither read nor parsed, and `readText` reads a reused file from disk only when asked.
  // `useCache: false` parses everything; `paths` limits the rescan. Nothing is written here.
  // recheck (spec 029, D-59): with a usable scan cache, check only these paths and take every other file from the
  // cache. The result then has recheckable: true and changed: whether a rechecked file differs from the cache.
  async function codeFacts(project, { paths = [], full = false, useCache = true, recheck } = {}) {
    if (evidenceProvider) {
      const facts = await evidenceProvider.scan({ paths: [] });
      const contents = new Map((facts.scan?.files ?? []).map((file) => [file.path, file.content]));
      return { facts, readText: (path) => contents.get(path) ?? null, scanCache: null, drift: null, hadCache: false, settings: null };
    }
    const settings = scanSettings(project.settings?.scan);
    const cache = useCache ? await loadScanCache(store.paths.specDir) : null;
    const only = Array.isArray(recheck);
    const inc = await incrementalScan(root, { cache, settings, paths: only ? recheck : paths, full, only });
    const changed = inc.reparse.length > 0 || inc.drift.added.length > 0 || inc.drift.changed.length > 0 || inc.drift.removed.length > 0;
    // Facts built from the cache alone depend only on the cache object (kept while scan.json is unchanged), so
    // they are reused; building them means a code graph over every file (spec 029 plan 4).
    const reusable = only && inc.usedCache && !changed;
    let facts = reusable ? CACHED_FACTS.get(cache)?.get(inc.scan.revision) : undefined;
    if (!facts) {
      const registry = createCachingRegistry(parserRegistry, inc.entries);
      const provider = new BabelEvidenceProvider({ root, parserRegistry: registry, scanImpl: async () => inc.scan });
      facts = await provider.scan({ paths: [] });
      if (reusable) {
        if (!CACHED_FACTS.has(cache)) CACHED_FACTS.set(cache, new Map());
        CACHED_FACTS.get(cache).set(inc.scan.revision, facts);
      }
    }
    const scanned = new Map(inc.scan.files.map((file) => [file.path, file]));
    const loaded = new Map();
    const readText = (path) => {
      const file = scanned.get(path);
      if (!file) return null;
      if (typeof file.content === "string") return file.content;
      if (!loaded.has(path)) {
        let text = null;
        try {
          text = readFileSync(join(root, ...path.split("/")), "utf8");
        } catch {
          // A file removed since the walk reads as missing.
        }
        loaded.set(path, text);
      }
      return loaded.get(path);
    };
    // Reads reused files ahead of readText, several at a time, into the same map: the comparison reads each
    // linked file once, one at a time otherwise (spec 021). A path readText would not serve is skipped.
    const preload = async (paths) => {
      const pending = [...paths].filter((path) => typeof scanned.get(path)?.content !== "string" && !loaded.has(path));
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(PRELOAD_CONCURRENCY, pending.length) }, async () => {
        while (next < pending.length) {
          const path = pending[next];
          next += 1;
          const text = await readFile(join(root, ...path.split("/")), "utf8").catch(() => null);
          if (!loaded.has(path)) loaded.set(path, text);
        }
      }));
    };
    return {
      facts, readText, preload, scanCache: inc.toCache(), drift: inc.drift, hadCache: inc.hadCache, settings, cache,
      recheckable: only && inc.usedCache, changed
    };
  }

  // Files the comparison may read: the code ends of live links and the locators of evidence those links cite.
  // A superset is fine: preloading only moves reads earlier.
  function comparedSourcePaths(items, links, codeGraph) {
    const nodes = new Map((codeGraph?.nodes ?? []).map((node) => [node.id, node]));
    const evidence = new Set();
    const paths = new Set();
    for (const link of links) {
      if (link.status === "rejected") continue;
      for (const end of [link.from, link.to]) {
        if (typeof end !== "string" || !end.startsWith(CODE_PREFIX)) continue;
        const node = nodes.get(end.slice(CODE_PREFIX.length));
        const path = node?.type === "file" ? node.id : node?.file;
        if (typeof path === "string") paths.add(path);
      }
      for (const id of link.evidence ?? []) evidence.add(id);
    }
    for (const item of items) {
      if (evidence.has(item.id) && typeof item.locator?.path === "string") paths.add(item.locator.path);
    }
    return paths;
  }

  // Lists the store once and returns that listing with the report, so sync can build its drafts and findings
  // from it instead of reading every record again (spec 021). The revision uses the listing's stats: it
  // describes the records compared, without a second stat per file.
  async function compareNow(generatedAt, project, scope = {}) {
    const code = await codeFacts(project, scope);
    const stats = new Map();
    const items = await store.listItems({}, { stats });
    const links = await store.listLinks({}, { stats });
    if (code.preload) await code.preload(comparedSourcePaths(items, links, code.facts.codeGraph));
    const report = await compareSpecToCode({
      items, links, scan: code.facts.scan, codeGraph: code.facts.codeGraph,
      symbols: code.facts.symbols, routes: code.facts.routes, readText: code.readText,
      storeRevision: await store.revision({ stats })
    });
    if (report.scan?.truncated) {
      const maxFiles = code.settings?.maxFiles ?? null;
      report.diagnostics.push({
        code: "scan-truncated", maxFiles,
        message: `Scan stopped at ${maxFiles ?? "the file cap"} files; raise settings.scan.maxFiles in .spec/project.json to scan the rest`
      });
    }
    return { report: { generatedAt, ...report }, scanCache: code.scanCache, items, links };
  }

  async function checkSyncInput(body) {
    if (!isObject(body)) throw invalid("input", "type", "must be an object");
    const { paths = [], full } = body;
    if (full !== undefined && typeof full !== "boolean") throw invalid("full", "type", "must be a boolean");
    if (!Array.isArray(paths)) throw invalid("paths", "type", "must be an array of paths");
    if (paths.length > SYNC_PATH_LIMIT) throw invalid("paths", "max", `must have at most ${SYNC_PATH_LIMIT} entries`);
    const checked = [];
    for (const [index, path] of paths.entries()) {
      if (typeof path !== "string" || path.length === 0) throw invalid(`paths[${index}]`, "type", "must be a non-empty string");
      checked.push((await resolveInsideRoot(root, path, { mustExist: true })).relative);
    }
    // The root itself ("." resolves to "") means the whole tree.
    return { paths: checked.includes("") ? [] : checked, full: full === true };
  }

  const findingSeverity = (severity) => (severity === "none" ? "info" : severity);
  const codeRefsText = (entries) => entries.map((entry) => entry.code).join(", ") || "no linked code";

  // One draft per non-covered result (data model "Findings"); undocumented entries target their code ref.
  function syncDrafts(report, itemsById, linksById) {
    const drafts = [];
    for (const result of report.requirements) {
      if (result.class === "covered") continue;
      const base = {
        detector: `sync.${result.class}`, category: result.class, severity: findingSeverity(result.severity), targets: [result.id],
        evidence: itemsById.get(result.id)?.evidence ?? [], confidence: result.confidence
      };
      if (result.class === "partial") {
        const unmatched = result.clauses.filter((clause) => !clause.matched).length;
        const noTest = result.reasons.includes("no-test");
        drafts.push({
          ...base,
          message: `${unmatched} of ${result.clauses.length} clauses not found in ${codeRefsText(result.implementation)}.${noTest ? " No approved test link." : ""}`,
          suggestedFix: unmatched > 0 ? "Implement the missing clause or link the code that does." : "Link a test that verifies this requirement.",
          fingerprintKey: [...result.reasons].sort().join(",")
        });
      } else if (result.class === "missing") {
        drafts.push({ ...base, message: "No approved implementation link.", suggestedFix: "Implement it, or link the code that implements it.", fingerprintKey: "missing" });
      } else if (result.class === "contradiction") {
        const own = result.contradictions.filter((entry) => entry.heuristic === "H2" || linksById.get(entry.link)?.from === result.id);
        for (const entry of own) {
          drafts.push({
            ...base, confidence: entry.confidence, message: entry.reason,
            suggestedFix: "Decide which side is right: reject the link, or change the requirement or the code.",
            fingerprintKey: entry.heuristic === "H1" ? `H1:${entry.link}` : `H2:${entry.with}`
          });
        }
      } else if (result.class === "stale") {
        drafts.push({
          ...base,
          message: result.stale.map((entry) => (entry.evidence
            ? `Evidence ${entry.evidence} no longer matches the code.`
            : `Linked code ${entry.code} no longer exists.`)).join(" "),
          suggestedFix: "Check the code, then capture new evidence or update the link.",
          fingerprintKey: result.stale.map((entry) => entry.evidence ?? entry.code).sort().join(",")
        });
      } else {
        drafts.push({
          ...base, message: "No implementation, clauses or candidates to check.",
          suggestedFix: "Add acceptance criteria, or link the code that implements it.", fingerprintKey: "unverifiable"
        });
      }
    }
    for (const entry of report.undocumented) {
      // Route refs have spaces and colons, which CODE_REF_PATTERN rejects; such a finding targets the route's file and
      // keeps the route in its fingerprint, as spec 013 does for route links.
      const target = CODE_REF_PATTERN.test(entry.code) ? entry.code : `code:${entry.path}`;
      drafts.push({
        detector: "sync.undocumented", category: "undocumented", severity: findingSeverity(entry.severity), targets: [target],
        message: entry.kind === "api" ? `Route ${entry.name} is not linked to any spec item.` : `Exported ${entry.kind} ${entry.name} is not linked to any spec item.`,
        suggestedFix: "Link it to the spec item it serves, or resolve this finding as accepted-risk if it is internal.",
        fingerprintKey: target === entry.code ? "undocumented" : `undocumented:${entry.code}`, evidence: [], confidence: 0.6
      });
    }
    return drafts;
  }

  async function sync(input = {}, rawOptions) {
    const body = input ?? {};
    const { dryRun, idempotencyKey, ...request } = isObject(body) ? body : {};
    // Options may come as the second argument (CLI, MCP) or inside the input (product scope §6.6).
    const options = readOptions(rawOptions ?? { dryRun, idempotencyKey });
    let scope;
    return mutate("sync", [request], options, async () => {
      scope = await checkSyncInput(isObject(body) ? request : body);
      await requireAgent("propose");
    }, async (ctx) => {
      const { report, scanCache, items, links } = await compareNow(ctx.now, ctx.project, scope);
      const files = [];
      const cache = [];
      let created = [];
      let updated = [];
      if (typeof findingsWriter === "function") {
        const drafts = syncDrafts(report, new Map(items.map((item) => [item.id, item])), new Map(links.map((link) => [link.id, link])));
        // listItems() returns each type folder in compareIds order, so this matches listItems({ type: "finding" }).
        const stored = items.filter((item) => item.type === "finding");
        const recorded = await findingsWriter(ctx, drafts, { scope: { detectors: [...SYNC_DETECTORS], targets: null }, run: "sync", stored });
        files.push(...recorded.files);
        cache.push({ name: FINDINGS_INDEX, value: recorded.index });
        created = recorded.findings.filter((entry) => entry.change === "created").map((entry) => entry.item.id);
        updated = [
          ...recorded.findings.filter((entry) => entry.change === "updated" || entry.change === "reopened").map((entry) => entry.item.id),
          ...recorded.resolved.map((item) => item.id)
        ];
      } else {
        report.diagnostics.push({ code: "findings-writer-missing", message: "No findings writer is available; findings were not recorded" });
      }
      cache.unshift({ name: VERIFICATION_CACHE, value: report, listed: true });
      if (scanCache) cache.push({ name: SCAN_CACHE_FILE, value: scanCache });
      const counts = report.summary;
      return {
        result: report,
        files,
        cache,
        audit: {
          operation: "sync", target: "*", beforeVersion: null, afterVersion: null,
          summary: `sync: ${counts.covered} covered, ${counts.partial} partial, ${counts.missing} missing, ${counts.contradiction} contradiction, ` +
            `${counts.stale} stale, ${counts.unverifiable} unverifiable, ${counts.undocumented} undocumented`,
          details: { counts, created, updated }
        }
      };
    });
  }

  // Writes only the cache: no audit record, no findings. Safe on a read-only checkout apart from .spec/.cache/.
  async function verify({ failOn = "high" } = {}) {
    if (!SEVERITY_ORDER.includes(failOn)) throw invalid("failOn", "enum", `must be one of: ${SEVERITY_ORDER.join(", ")}`);
    await requireRead();
    const project = await store.readProject();
    const now = clock();
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new TypeError("clock must return a valid Date");
    // verify reads the scan cache to skip parsing but leaves it as sync wrote it.
    const { report } = await compareNow(now.toISOString(), project);
    try {
      await store.writeCache(VERIFICATION_CACHE, report);
    } catch {
      report.diagnostics.push({ code: "cache-write-failed", message: `Could not write .spec/.cache/${VERIFICATION_CACHE}` });
    }
    const worst = worstSeverity(report);
    const failed = failOn !== "none" && worst !== "none" && SEVERITY_ORDER.indexOf(worst) >= SEVERITY_ORDER.indexOf(failOn);
    return { report, failOn, failed, worst };
  }

  // ---------- impact and trace (spec 016, data-model.md) ----------
  // Both are read-only: they read the store and the scan cache and write nothing, not even the cache.

  const IMPACT_FORMS = ["id", "paths", "changed"];
  const prefixedRevision = (value) => (value ? (String(value).startsWith("sha256:") ? value : `sha256:${value}`) : null);

  function checkStartId(id, path = "id") {
    if (typeof id !== "string" || id.length === 0) throw invalid(path, "type", "must be a non-empty string");
    if (!isItemId(id) && !CODE_REF_PATTERN.test(id)) throw invalid(path, "pattern", "must be an item ID or a code ref");
  }

  // Throws NOT_FOUND unless `id` is an item in the store or a node of the graph about to be walked.
  function requireStart(id, items, graphHas) {
    const item = items.find((entry) => entry.id === id);
    if (isItemId(id) ? !item : !graphHas(id)) throw new SpecError("NOT_FOUND", `No item or code node ${id}`, { id });
    return item ?? null;
  }

  async function impact(input) {
    if (!isObject(input)) throw invalid("input", "type", "must be an object with one of id, paths or changed");
    const forms = IMPACT_FORMS.filter((key) => input[key] !== undefined);
    if (forms.length !== 1) {
      throw invalid("input", "oneOf", "must have exactly one of id, paths or changed", { forms });
    }
    const [form] = forms;
    if (form === "id") checkStartId(input.id);
    if (form === "changed" && input.changed !== true) throw invalid("changed", "type", "must be true");
    let requested = [];
    if (form === "paths") {
      const { paths } = input;
      if (!Array.isArray(paths) || paths.length === 0) throw invalid("paths", "type", "must be a non-empty array of paths");
      if (paths.length > SYNC_PATH_LIMIT) throw invalid("paths", "max", `must have at most ${SYNC_PATH_LIMIT} entries`);
      for (const [index, path] of paths.entries()) {
        if (typeof path !== "string" || path.length === 0) throw invalid(`paths[${index}]`, "type", "must be a non-empty string");
        const { relative } = await resolveInsideRoot(root, path);
        if (relative === "") throw invalid(`paths[${index}]`, "pattern", "must name a file or folder below the root");
        requested.push(relative);
      }
      requested = [...new Set(requested)];
    }
    await requireRead();
    const project = await store.readProject();
    if (form === "changed" && !(await loadScanCache(store.paths.specDir))) {
      throw new SpecError("VALIDATION_FAILED", "No scan cache to compare with; run speccraft sync first", { reason: "no-scan-cache" });
    }

    // One stat per store file: the revision describes the same file states as the records read here.
    const stats = new Map();
    const items = await store.listItems({}, { shared: true, stats });
    const links = await store.listLinks({}, { shared: true, stats });
    const changesets = await store.listChangesets({}, { shared: true, stats });
    const code = await codeFacts(project);
    const codeGraph = code.facts.codeGraph;
    const revisions = { storeRevision: await store.revision({ stats }), codeRevision: prefixedRevision(code.facts.scan?.revision) };

    if (form === "id") {
      const codeIds = new Set((codeGraph?.nodes ?? []).map((node) => `${CODE_PREFIX}${node.id}`));
      const linkEnds = new Set(links.flatMap((link) => [link.from, link.to]));
      const item = requireStart(input.id, items, (id) => codeIds.has(id) || linkEnds.has(id));
      const ctx = createImpactContext({ items, links, changesets, codeGraph, extraStatuses: item ? [item.status] : [] });
      if (!ctx.nodesById.has(input.id)) throw new SpecError("NOT_FOUND", `No item or code node ${input.id}`, { id: input.id });
      return structuredClone(impactFromItem(ctx, input.id, revisions));
    }

    const ctx = createImpactContext({ items, links, changesets, codeGraph });
    const drift = code.drift ?? { added: [], changed: [], removed: [] };
    if (form === "changed") {
      const changes = [
        ...drift.added.map((path) => ({ path, change: "added" })),
        ...drift.changed.map((path) => ({ path, change: "changed" })),
        ...drift.removed.map((path) => ({ path, change: "removed" }))
      ];
      return structuredClone(impactFromPaths(ctx, changes, { kind: "changed", computedFrom: "scan-cache", ...revisions }));
    }

    const scanned = (code.facts.scan?.files ?? []).map((file) => file.path);
    const added = new Set(code.hadCache ? drift.added : []);
    const changes = new Map();
    for (const path of requested) {
      const under = scanned.filter((entry) => entry === path || entry.startsWith(`${path}/`));
      if (under.length > 0) {
        for (const entry of under) changes.set(entry, added.has(entry) ? "added" : "changed");
        continue;
      }
      // Not a scanned source file: it still exists (a doc, a skipped file) or it was removed.
      const exists = await stat(join(root, ...path.split("/"))).then(() => true, () => false);
      changes.set(path, exists ? "changed" : "removed");
    }
    return structuredClone(impactFromPaths(ctx, [...changes].map(([path, change]) => ({ path, change })), { computedFrom: "input", ...revisions }));
  }

  async function traceItem(id, { depth = TRACE_DEFAULT_DEPTH } = {}) {
    checkStartId(id);
    if (!Number.isInteger(depth) || depth < 1 || depth > TRACE_MAX_DEPTH) {
      throw invalid("depth", "max", `must be an integer from 1 to ${TRACE_MAX_DEPTH}`);
    }
    await requireRead();
    await store.readProject();
    const items = await store.listItems({}, { shared: true });
    const links = await store.listLinks({}, { shared: true });
    const linkEnds = new Set(links.flatMap((link) => [link.from, link.to]));
    const item = requireStart(id, items, (ref) => linkEnds.has(ref));
    // Links only: code-graph edges are not followed, so code nodes appear only as link endpoints.
    const ctx = createImpactContext({ items, links, codeGraph: null, extraStatuses: item ? [item.status] : [] });
    if (!ctx.nodesById.has(id)) throw new SpecError("NOT_FOUND", `No item or code node ${id}`, { id });
    return structuredClone(traceFrom(ctx, id, { depth }));
  }

  // ---------- context (spec 015, data-model.md) ----------
  // Read-only: reads the store, the verification cache and the scan cache, and writes nothing.

  const CONTEXT_TASK_LIMIT = 2000;

  // Line range, kind and test-ness of each code ref, from the code graph (tasks.md A1).
  function codeInfoIndex(codeGraph) {
    const index = new Map();
    for (const node of codeGraph?.nodes ?? []) {
      const ref = `${CODE_PREFIX}${node.id}`;
      if (node.type === "file") index.set(ref, { kind: "file", path: node.id, line: null, endLine: null, test: isTestFile(node.id) });
      else if (node.type === "symbol") index.set(ref, { kind: node.kind ?? "symbol", path: node.file, line: node.line ?? null, endLine: node.endLine ?? node.line ?? null, test: false });
      else if (node.type === "test") index.set(ref, { kind: "test", path: node.file, line: node.line ?? null, endLine: node.endLine ?? node.line ?? null, test: true });
      else if (node.type === "api") index.set(ref, { kind: "route", path: node.file, line: node.line ?? null, endLine: node.endLine ?? node.line ?? null, test: false });
    }
    return index;
  }

  async function buildContext(input = {}) {
    if (!isObject(input)) throw invalid("input", "type", "must be an object with target, budget and task");
    const { target, budget, task = null } = input;
    if (typeof target !== "string" || !isItemId(target)) throw invalid("target", "pattern", "must be an item ID");
    if (budget !== undefined && (!Number.isInteger(budget) || budget < MIN_BUDGET || budget > MAX_BUDGET)) {
      throw invalid("budget", "range", `must be an integer from ${MIN_BUDGET} to ${MAX_BUDGET}`);
    }
    if (task !== null && (typeof task !== "string" || task.trim() === "" || task.length > CONTEXT_TASK_LIMIT)) {
      throw invalid("task", "type", `must be a non-empty string of at most ${CONTEXT_TASK_LIMIT} characters`);
    }
    await requireRead();
    const project = await store.readProject();
    const stats = new Map();
    const items = await store.listItems({}, { shared: true, stats });
    if (!items.some((item) => item.id === target)) throw new SpecError("NOT_FOUND", `No item ${target}`, { id: target });
    const links = await store.listLinks({}, { shared: true, stats });
    const storeRevision = await store.revision({ stats });
    // Verification states only when the cache was computed from this store (tasks.md A4).
    const cached = await store.readCache(VERIFICATION_CACHE).catch(() => null);
    const fresh = cached && cached.storeRevision === storeRevision && isObject(cached.verificationState);
    const findings = items.filter((item) => item.type === "finding");

    // Compiles from one set of code facts and records every source path the package looked at: line ranges come
    // only through codeInfo and excerpts only through readGuarded (spec 029 tasks.md A3).
    const compileWith = async (code, touched) => {
      const scanFiles = code.facts.scan?.files ?? [];
      if (!SCANNED_PATHS.has(scanFiles)) SCANNED_PATHS.set(scanFiles, new Set(scanFiles.map((file) => file.path)));
      const scanned = SCANNED_PATHS.get(scanFiles);
      const graph = code.facts.codeGraph ?? {};
      if (!CODE_INFO.has(graph)) CODE_INFO.set(graph, codeInfoIndex(code.facts.codeGraph));
      const infoByRef = CODE_INFO.get(graph);
      // Excerpts only from scanned source files, through the path guard (FR-007, tasks.md A2).
      const readGuarded = async (path) => {
        touched.add(path);
        if (!scanned.has(path)) return null;
        try {
          await resolveInsideRoot(root, path, { mustExist: true });
        } catch {
          return null;
        }
        return code.readText(path);
      };
      const codeInfo = (ref) => {
        const info = infoByRef.get(ref) ?? null;
        if (info?.path) touched.add(info.path);
        return info;
      };
      // items and links are shared frozen records (store listItems { shared: true }); the package gets its own copy.
      return structuredClone(await compileContextPackage({
        target,
        task: task === null ? null : task.trim(),
        budget: budget ?? project.settings?.defaultBudget ?? 4000,
        items,
        links,
        findings,
        verificationState: fresh ? cached.verificationState : null,
        verification: fresh ? "cached" : "not-run",
        codeInfo,
        readGuarded,
        symbols: code.facts.symbols ?? [],
        revisions: { storeRevision, codeRevision: prefixedRevision(code.facts.scan?.revision) }
      }));
    };

    // D-59: code facts come from the last scan; only the files the package uses are checked, and if one changed
    // the package is compiled again from rechecked facts. Without a usable scan cache this is one full scan.
    let code = await codeFacts(project, { recheck: [] });
    const checked = new Set();
    for (let round = 0; ; round += 1) {
      const touched = new Set();
      const result = await compileWith(code, touched);
      if (!code.recheckable) return result;
      const unchecked = [...touched].filter((path) => !checked.has(path));
      if (unchecked.length === 0 || round === CONTEXT_RECHECK_ROUNDS) return result;
      for (const path of unchecked) checked.add(path);
      const next = await codeFacts(project, { recheck: [...checked].sort() });
      if (!next.changed && !code.changed) return result;
      code = next;
    }
  }

  // ---------- doctor (contract §3) ----------

  async function scanStoreFiles() {
    const errors = [];
    const records = { items: [], links: [], changesets: [] };
    const maxInUse = {};
    const note = (path, error) => errors.push({
      path, code: error instanceof SpecError ? error.code : "INTERNAL",
      details: error instanceof SpecError ? error.details : { reason: "unreadable" }
    });
    const seen = (id) => {
      const parsed = parseId(id);
      if (parsed) maxInUse[parsed.prefix] = Math.max(maxInUse[parsed.prefix] ?? 0, parsed.n);
      return parsed;
    };
    const names = async (directory) => {
      try {
        return (await readdir(directory, { withFileTypes: true }));
      } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
      }
    };
    for (const folder of await names(store.paths.itemsDir)) {
      if (!folder.isDirectory()) continue;
      for (const entry of await names(join(store.paths.itemsDir, folder.name))) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const path = `.spec/items/${folder.name}/${entry.name}`;
        const id = entry.name.slice(0, -".json".length);
        const parsed = seen(id);
        if (!parsed || parsed.type !== folder.name) {
          errors.push({ path, code: "STORE_CORRUPT", details: { path, reason: "file name does not match its folder" } });
          continue;
        }
        try {
          records.items.push(await store.readItem(id));
        } catch (error) {
          note(path, error);
        }
      }
    }
    for (const [kind, directory, prefix, read] of [
      ["links", store.paths.linksDir, "LINK", store.readLink],
      ["changesets", store.paths.changesetsDir, "CS", store.readChangeset]
    ]) {
      for (const entry of await names(directory)) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const path = `.spec/${kind}/${entry.name}`;
        const id = entry.name.slice(0, -".json".length);
        if (seen(id)?.prefix !== prefix) {
          errors.push({ path, code: "STORE_CORRUPT", details: { path, reason: "invalid file name" } });
          continue;
        }
        try {
          records[kind].push(await read(id));
        } catch (error) {
          note(path, error);
        }
      }
    }
    let project = null;
    try {
      project = await store.readProject();
    } catch (error) {
      note(".spec/project.json", error);
    }
    try {
      await loadAgents(root);
    } catch (error) {
      note(".spec/agents.json", error);
    }
    return { errors, records, maxInUse, project };
  }

  function findMissingReferences({ items, links, changesets }) {
    const itemIds = new Set(items.map((item) => item.id));
    const linkIds = new Set(links.map((link) => link.id));
    const missing = [];
    const check = (from, ref, known) => {
      if (!known.has(ref)) missing.push({ from, ref });
    };
    for (const item of items) {
      for (const ref of item.evidence ?? []) check(item.id, ref, itemIds);
      if (item.type === "clarification") check(item.id, item.target, itemIds);
    }
    for (const link of links) {
      for (const ref of link.evidence ?? []) check(link.id, ref, itemIds);
      for (const end of [link.from, link.to]) if (isItemId(end)) check(link.id, end, itemIds);
    }
    for (const changeset of changesets.filter((record) => record.status === "open")) {
      for (const op of changeset.operations) {
        if (op.op === "unlink") check(changeset.id, op.target, linkIds);
        else if (op.target !== undefined) check(changeset.id, op.target, itemIds);
      }
    }
    return missing;
  }

  async function doctor() {
    await requireRead();
    const checks = [];
    const add = (name, ok, message, details = {}) => checks.push({ name, ok, message, details });
    const major = Number(process.versions.node.split(".")[0]);
    add("node-version", major >= MIN_NODE_MAJOR, major >= MIN_NODE_MAJOR ? "ok" : `Node.js ${MIN_NODE_MAJOR} or later is required`, { found: process.versions.node });
    const storeChecks = ["files-valid", "audit-chain", "references", "counters", "lock", "changesets"];
    if (!(await store.isInitialized())) {
      add("store-initialized", false, "No SpecCraft store here; run init first");
      for (const name of storeChecks) add(name, false, "skipped: store not initialized");
      return { ok: false, checks };
    }
    add("store-initialized", true, "ok");

    const scan = await scanStoreFiles();
    add("files-valid", scan.errors.length === 0, scan.errors.length === 0 ? "ok" : `${scan.errors.length} store file(s) failed to load`, { errors: scan.errors });

    const audit = await store.verifyAudit();
    add("audit-chain", audit.ok, audit.ok ? "ok" : `Audit chain broken at record ${audit.brokenAt}: ${audit.reason}`,
      audit.ok ? {} : { brokenAt: audit.brokenAt, reason: audit.reason });

    const missing = findMissingReferences(scan.records);
    add("references", missing.length === 0, missing.length === 0 ? "ok" : `${missing.length} reference(s) point at missing records`, { missing });

    if (!scan.project) {
      add("counters", false, "project.json could not be read", {});
    } else {
      const low = Object.entries(scan.maxInUse)
        .filter(([prefix, max]) => (scan.project.counters[prefix] ?? 0) < max)
        .map(([prefix, max]) => ({ prefix, counter: scan.project.counters[prefix] ?? 0, maxInUse: max }));
      add("counters", low.length === 0, low.length === 0 ? "ok" : "A counter is lower than an ID in use; new IDs would collide", { counters: low });
    }

    let lockAge = null;
    try {
      lockAge = Date.now() - (await stat(store.paths.lockFile)).mtimeMs;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const staleLock = lockAge !== null && lockAge > STALE_LOCK_MS;
    add("lock", !staleLock, staleLock ? "The store lock is older than 10 minutes; a process may have crashed" : "ok", staleLock ? { ageMs: lockAge } : {});

    const partial = scan.records.changesets
      .filter((changeset) => changeset.status === "open")
      .filter((changeset) => scan.records.items.some((item) => (item.history ?? []).some((entry) => entry.changeset === changeset.id)))
      .map((changeset) => changeset.id);
    add("changesets", partial.length === 0, partial.length === 0 ? "ok" : "Open change set(s) were partially applied", { ids: partial });

    checks.push(await tokenCheck());
    // A warning (spec 026) is reported but does not make the store unhealthy.
    return { ok: checks.every((check) => check.ok || check.level === "warning"), checks };
  }

  // Warns about HTTP tokens that expired, expire within 14 days or have no expiry (spec 026 FR-008).
  async function tokenCheck() {
    let config;
    try {
      config = await loadAgents(root);
    } catch {
      return { name: "tokens", ok: true, message: "skipped: agents.json unreadable", details: {} };
    }
    const now = clock();
    const details = { expired: [], expiringSoon: [], noExpiry: [] };
    const bucket = { expired: details.expired, soon: details.expiringSoon, "no-expiry": details.noExpiry };
    for (const entry of config.actors) bucket[tokenExpiryState(entry, now)]?.push(entry.id);
    const parts = [
      details.expired.length && `${details.expired.length} expired`,
      details.expiringSoon.length && `${details.expiringSoon.length} expire within 14 days`,
      details.noExpiry.length && `${details.noExpiry.length} have no expiry`
    ].filter(Boolean);
    if (parts.length === 0) return { name: "tokens", ok: true, message: "ok", details: {} };
    return { name: "tokens", ok: false, level: "warning", message: `HTTP tokens: ${parts.join(", ")}; recreate them with speccraft token create`, details };
  }

  // ---------- Spec Kit interop and agent files (spec 017, contracts/service-methods.md) ----------

  // These methods take one object: their own fields plus dryRun and idempotencyKey (the HTTP routes merge them).
  function speckitInput(input, allowed, method) {
    if (input !== undefined && input !== null && !isObject(input)) throw invalid("input", "type", "must be an object");
    const { dryRun, idempotencyKey, ...body } = input ?? {};
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) throw invalid(key, "unknown", `is not accepted by ${method}`);
    }
    return { body, options: readOptions({ dryRun, idempotencyKey }) };
  }

  const joinRelative = (base, rest) => (base ? `${base}/${rest}` : rest);
  const importTag = (key) => `speckit-${sha256Hex(key).slice(0, 24)}`;
  const stamp = (ctx) => ({ createdAt: ctx.now, createdBy: who, updatedAt: ctx.now, updatedBy: who });

  async function readTextIfExists(absolute) {
    try {
      return await readFile(absolute, "utf8");
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    }
  }

  async function listSubfolders(absolute) {
    try {
      const entries = await readdir(absolute, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    }
  }

  // Approved rules, required requirements and entities one approved outgoing link away (mapping contract).
  function exportRelated(item, links, byId) {
    const rules = new Map();
    const requirements = new Map();
    const entities = new Map();
    for (const link of links) {
      if (link.from !== item.id || link.status !== "approved") continue;
      const other = byId.get(link.to);
      if (!other || other.status !== "approved") continue;
      if (other.type === "rule" && RULE_LINK_TYPES.includes(link.type)) rules.set(other.id, other);
      else if (other.type === "requirement" && link.type === "requires") requirements.set(other.id, other);
      else if (other.type === "entity") entities.set(other.id, other);
    }
    return { rules: [...rules.values()], requirements: [...requirements.values()], entities: [...entities.values()] };
  }

  async function exportSpeckit(input) {
    const { body, options } = speckitInput(input, ["out", "ids", "force"], "exportSpeckit");
    const { out = "specs", ids, force = false } = body;
    let target;
    return mutate("exportSpeckit", [body], options, async () => {
      if (typeof out !== "string") throw invalid("out", "type", "must be a path");
      if (typeof force !== "boolean") throw invalid("force", "type", "must be a boolean");
      if (ids !== undefined) {
        if (!Array.isArray(ids) || ids.length === 0 || ids.length > EXPORT_IDS_LIMIT) {
          throw invalid("ids", "type", `must be an array of 1 to ${EXPORT_IDS_LIMIT} requirement IDs`);
        }
        ids.forEach((id, index) => {
          if (typeof id !== "string") throw invalid(`ids[${index}]`, "type", "must be a string");
          if (ids.indexOf(id) !== index) throw invalid(`ids[${index}]`, "unique", "must not repeat an ID");
        });
      }
      await requireAgent("propose");
      target = await resolveInsideRoot(root, out);
    }, async (ctx) => {
      const items = await store.listItems({}, { shared: true });
      const byId = new Map(items.map((item) => [item.id, item]));
      let chosen;
      if (ids === undefined) {
        chosen = items.filter((item) => item.type === "requirement" && item.status === "approved");
      } else {
        // Every ID is checked before any file is written (FR-006).
        const missing = ids.filter((id) => !byId.has(id));
        if (missing.length > 0) throw new SpecError("NOT_FOUND", `No item ${missing.join(", ")}`, { ids: missing });
        const fields = [];
        ids.forEach((id, index) => {
          const item = byId.get(id);
          if (item.type !== "requirement") fields.push({ path: `ids[${index}]`, rule: "must-be-requirement", message: `${id} is not a requirement` });
          else if (item.status !== "approved") fields.push({ path: `ids[${index}]`, rule: "must-be-approved", message: `${id} is ${item.status}, not approved` });
        });
        if (fields.length > 0) throw new SpecError("VALIDATION_FAILED", fields[0].message, { fields });
        chosen = ids.map((id) => byId.get(id));
      }
      chosen = [...chosen].sort((a, b) => compareIds(a.id, b.id));
      const links = await store.listLinks({}, { shared: true });

      // Folders already under `out`: a marker names the requirement a folder belongs to.
      const folders = await listSubfolders(target.absolute);
      const markerFolder = new Map();
      const slugOwner = new Map();
      for (const name of folders) {
        const text = await readTextIfExists(join(target.absolute, name, "spec.md"));
        const marker = text === null ? null : readExportMarker(text);
        if (marker && !markerFolder.has(marker.id)) markerFolder.set(marker.id, name);
        const slug = /^\d{3}-(.+)$/.exec(name)?.[1];
        if (slug && !slugOwner.has(slug)) slugOwner.set(slug, marker?.id ?? null);
      }
      let next = Number(nextFolderNumber(folders));

      const entries = [];
      const repoFiles = [];
      for (const item of chosen) {
        let folder = markerFolder.get(item.id);
        if (!folder) {
          const base = slugify(item.title);
          let slug = base;
          for (let n = 2; slugOwner.has(slug) && slugOwner.get(slug) !== item.id; n += 1) slug = `${base}-${n}`;
          slugOwner.set(slug, item.id);
          folder = `${String(next).padStart(3, "0")}-${slug}`;
          next += 1;
        }
        const path = joinRelative(target.relative, `${folder}/spec.md`);
        const { absolute } = await resolveInsideRoot(root, path);
        const content = renderSpeckitSpec(item, exportRelated(item, links, byId), { folder });
        const existing = await readTextIfExists(absolute);
        let action;
        if (existing === null) action = "created";
        else if (isHandEdited(existing) && !force) action = "skipped-edited";
        else if (exportBody(existing) === exportBody(content)) action = "unchanged";
        else action = "updated";
        const warnings = (item.acceptanceCriteria ?? []).length === 0 ? ["no-acceptance-criteria"] : [];
        entries.push({ id: item.id, folder: joinRelative(target.relative, folder), path, action, warnings });
        if (action === "created" || action === "updated") {
          repoFiles.push({ path, absolute, content, action: action === "created" ? "create" : "update" });
        }
      }
      const result = { entries };
      if (repoFiles.length === 0) return { result, files: [] };
      const idsWith = (action) => entries.filter((entry) => entry.action === action).map((entry) => entry.id);
      return {
        result,
        repoFiles,
        audit: {
          operation: "export", target: "*", beforeVersion: null, afterVersion: null,
          summary: `export ${repoFiles.length} requirements to ${target.relative || "."}`,
          details: { created: idsWith("created"), updated: idsWith("updated") }
        }
      };
    });
  }

  async function importSpeckit(input) {
    const { body, options } = speckitInput(input, ["from"], "importSpeckit");
    const { from = "specs" } = body;
    let source;
    return mutate("importSpeckit", [body], options, async () => {
      if (typeof from !== "string") throw invalid("from", "type", "must be a path");
      await requireAgent("propose");
      source = await resolveInsideRoot(root, from, { mustExist: true });
      if (!(await stat(source.absolute)).isDirectory()) throw invalid("from", "type", "must name a folder");
    }, async (ctx) => {
      const items = await store.listItems({}, { shared: true });
      const byId = new Map(items.map((item) => [item.id, item]));
      // Earlier imports carry a `speckit-<hash>` tag of their source key (path#FR-NNN, path#USn or ref:<ID>).
      const byTag = new Map();
      for (const item of [...items].sort((a, b) => compareIds(a.id, b.id))) {
        for (const tag of item.tags ?? []) if (tag.startsWith("speckit-") && !byTag.has(tag)) byTag.set(tag, item);
      }
      const evidenceIndex = new Map();
      for (const item of items) {
        if (item.type !== "evidence" || item.kind !== "doc" || item.status === "rejected" || !item.locator?.path) continue;
        evidenceIndex.set([item.locator.path, item.locator.startLine, item.locator.endLine, item.contentHash].join("\u0000"), item);
      }
      // Updates already waiting in open change sets are not proposed again.
      const pending = new Set();
      for (const changeset of await store.listChangesets({ status: "open" })) {
        for (const op of changeset.operations) if (op.op === "update") pending.add(`${op.target}\u0000${stableStringify(op.patch)}`);
      }
      const { source: itemSource, confidence } = sourceAndConfidence({ source: "imported", confidence: IMPORT_CONFIDENCE });
      const status = initialStatus({ source: itemSource, actor: who });
      const report = { created: [], unchanged: [], changesets: [], skipped: [] };
      const files = [];
      const createdIds = new Set();
      const decoder = new TextDecoder("utf-8", { fatal: true });

      const addItem = (item) => {
        files.push({ kind: "item", value: item, expectedVersion: 0, action: "create" });
        report.created.push(item.id);
        createdIds.add(item.id);
        byId.set(item.id, item);
      };

      // A changed source line becomes an update in a change set, never a second item (FR-010).
      const proposeUpdate = (ops, key, existing, patch) => {
        if (createdIds.has(existing.id)) return report.skipped.push({ path: key, reason: "duplicate" });
        if (!EDITABLE_STATUSES.includes(existing.status)) return report.skipped.push({ path: key, reason: "not-editable" });
        const pendingKey = `${existing.id}\u0000${stableStringify(patch)}`;
        if (pending.has(pendingKey) || ops.some((op) => op.target === existing.id)) return report.unchanged.push(key);
        pending.add(pendingKey);
        return ops.push({ op: "update", target: existing.id, baseVersion: existing.version, patch });
      };

      for (const folder of await listSubfolders(source.absolute)) {
        const path = joinRelative(source.relative, `${folder}/spec.md`);
        const absolute = join(source.absolute, folder, "spec.md");
        let info;
        try {
          info = await stat(absolute);
        } catch (error) {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
          throw error;
        }
        if (!info.isFile()) continue;
        await resolveInsideRoot(root, path, { mustExist: true });
        if (info.size > IMPORT_FILE_LIMIT) {
          report.skipped.push({ path, reason: "file-too-large" });
          continue;
        }
        let text;
        try {
          text = decoder.decode(await readFile(absolute));
        } catch {
          report.skipped.push({ path, reason: "not-utf8" });
          continue;
        }
        text = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
        const parsed = parseSpeckitSpec(text, { path });
        if (parsed.frs.length === 0) {
          report.skipped.push({ path, reason: "no-functional-requirements" });
          continue;
        }
        const lines = text.split("\n");
        const evidenceFor = (startLine, endLine) => {
          const contentHash = lineRangeHash(text, startLine, endLine);
          const key = [path, startLine, endLine, contentHash].join("\u0000");
          let evidence = evidenceIndex.get(key);
          if (!evidence) {
            const excerpt = redactSecrets(lines.slice(startLine - 1, endLine).join("\n")).slice(0, EXCERPT_LIMIT);
            evidence = evidenceRecord(ctx, { id: ctx.nextId("EVD"), kind: "doc", locator: { path, startLine, endLine }, excerpt, contentHash });
            evidenceIndex.set(key, evidence);
            addItem(evidence);
          }
          return evidence.id;
        };
        const unchangedSource = (existing, contentHash) => byId.get(existing.evidence?.[0])?.contentHash === contentHash;

        const priority = filePriority(parsed);
        const markerId = parseId(parsed.marker?.id)?.prefix === "REQ" ? parsed.marker.id : null;
        const ops = [];
        const createdRequirements = [];
        for (const fr of parsed.frs) {
          const key = `${path}#${fr.key}`;
          const origin = fr.key === "FR-001" && markerId ? markerId : fr.refId;
          const tag = importTag(origin ? `ref:${origin}` : key);
          const mapped = origin ? byId.get(origin) : undefined;
          const existing = mapped?.type === "requirement" ? mapped : byTag.get(tag);
          if (existing) {
            if (collapse(existing.statement) === fr.statement || unchangedSource(existing, lineRangeHash(text, fr.startLine, fr.endLine))) {
              report.unchanged.push(key);
            } else {
              proposeUpdate(ops, key, existing, { statement: fr.statement });
            }
            continue;
          }
          const evidenceId = evidenceFor(fr.startLine, fr.endLine);
          const item = {
            id: ctx.nextId("REQ"), type: "requirement", kind: "functional", priority, title: titleFromStatement(fr.statement),
            statement: fr.statement, status, source: itemSource, confidence, version: 1, tags: ["speckit", tag],
            evidence: [evidenceId], reviews: [], history: [historyEntry(ctx, "create", 1)], ...stamp(ctx)
          };
          byTag.set(tag, item);
          createdIds.add(item.id);
          createdRequirements.push({ fr, item, evidenceId });
        }

        // One FR: its scenarios are its acceptance criteria. Several: one test-spec per story (mapping contract).
        const scenarios = parsed.stories.flatMap((story) => story.scenarios);
        if (parsed.frs.length === 1 && createdRequirements.length === 1 && scenarios.length > 0) {
          createdRequirements[0].item.acceptanceCriteria = scenarios.map(({ given, when, then }, index) => ({ id: `AC-${index + 1}`, given, when, then }));
        }
        for (const { fr, item, evidenceId } of createdRequirements) {
          addItem(validateItem(item));
          for (const question of fr.clarifications) {
            const text2000 = question.slice(0, 2000);
            const clarification = validateItem({
              id: ctx.nextId("CLAR"), type: "clarification", title: clarificationTitle(text2000), statement: text2000, question: text2000,
              target: item.id, answer: null, state: "open", answeredBy: null, answeredAt: null, status, source: itemSource, confidence,
              version: 1, tags: ["speckit"], evidence: [evidenceId], reviews: [], history: [historyEntry(ctx, "create", 1)], ...stamp(ctx)
            });
            addItem(clarification);
            const link = validateLink({
              id: ctx.nextId("LINK"), from: clarification.id, to: item.id, type: "derived-from", status: "proposed", source: itemSource,
              confidence, evidence: [evidenceId], rationale: `Imported from ${path}`, version: 1, ...stamp(ctx)
            });
            files.push({ kind: "link", value: link, expectedVersion: 0, action: "create" });
            report.created.push(link.id);
          }
        }
        if (parsed.frs.length > 1 && !parsed.marker) {
          for (const story of parsed.stories) {
            if (story.scenarios.length === 0) continue;
            const key = `${path}#US${story.n}`;
            const tag = importTag(key);
            const storyScenarios = story.scenarios.map(({ given, when, then }, index) => ({ id: `SC-${index + 1}`, given, when, then }));
            const existing = byTag.get(tag);
            if (existing) {
              if (stableStringify(existing.scenarios) === stableStringify(storyScenarios) ||
                unchangedSource(existing, lineRangeHash(text, story.startLine, story.endLine))) {
                report.unchanged.push(key);
              } else {
                proposeUpdate(ops, key, existing, { scenarios: storyScenarios });
              }
              continue;
            }
            const evidenceId = evidenceFor(story.startLine, story.endLine);
            const title = oneLine(story.title).slice(0, 200);
            const item = validateItem({
              id: ctx.nextId("TEST"), type: "test-spec", level: "e2e", title, statement: title, scenarios: storyScenarios,
              status, source: itemSource, confidence, version: 1, tags: ["speckit", tag], evidence: [evidenceId], reviews: [],
              history: [historyEntry(ctx, "create", 1)], ...stamp(ctx)
            });
            byTag.set(tag, item);
            addItem(item);
          }
        }
        for (let start = 0; start < ops.length; start += CHANGESET_OPERATION_LIMIT) {
          const changeset = await buildChangeset(ctx, {
            title: `Import ${path}`.slice(0, 200), rationale: `Imported from ${path}`,
            operations: ops.slice(start, start + CHANGESET_OPERATION_LIMIT)
          });
          files.push({ kind: "changeset", value: changeset, expectedVersion: 0, action: "create" });
          report.changesets.push(changeset.id);
        }
      }
      if (files.length === 0) return { result: report, files: [] };
      return {
        result: report,
        files,
        audit: {
          operation: "import", target: "*", beforeVersion: null, afterVersion: null,
          summary: `import from ${source.relative || "."}: ${report.created.length} created, ${report.changesets.length} change sets`,
          details: { created: report.created, changesets: report.changesets }
        }
      };
    });
  }

  async function generateAgentFiles(input) {
    const { body, options } = speckitInput(input, ["targets"], "generateAgentFiles");
    const { targets = ["agents", "claude"] } = body;
    return mutate("generateAgentFiles", [body], options, async () => {
      if (!Array.isArray(targets) || targets.length === 0) throw invalid("targets", "type", "must be a non-empty array");
      targets.forEach((name, index) => {
        if (!Object.hasOwn(AGENT_TARGETS, name)) {
          throw invalid(`targets[${index}]`, "unknown-target", `must be one of: ${Object.keys(AGENT_TARGETS).join(", ")}`);
        }
        if (targets.indexOf(name) !== index) throw invalid(`targets[${index}]`, "unique", "must not repeat a target");
      });
      await requireAgent("propose");
    }, async (ctx) => {
      const projectName = ctx.project.name || basename(root);
      const toolNames = listToolNames();
      const results = [];
      const repoFiles = [];
      // Every file is merged before any is written, so a bad marker in one leaves both untouched.
      for (const name of targets) {
        const path = AGENT_TARGETS[name];
        const { absolute } = await resolveInsideRoot(root, path);
        const existing = await readTextIfExists(absolute);
        const merged = mergeAgentSection(existing ?? "", renderAgentSection(name, { projectName, toolNames }), { file: path });
        results.push({ target: name, path, action: merged.action });
        if (merged.action !== "unchanged") {
          repoFiles.push({ path, absolute, content: merged.text, action: existing === null ? "create" : "update" });
        }
      }
      const result = { files: results };
      if (repoFiles.length === 0) return { result, files: [] };
      const paths = repoFiles.map((entry) => entry.path);
      return {
        result,
        repoFiles,
        audit: {
          operation: "export", target: "*", beforeVersion: null, afterVersion: null,
          summary: `generate agent files: ${paths.join(", ")}`, details: { files: paths }
        }
      };
    });
  }

  const service = {
    init,
    getProject,
    getItem,
    listItems,
    search,
    getLink,
    listLinks,
    getChangeset,
    listChangesets,
    readAudit,
    doctor,
    createItem,
    updateItem,
    transition,
    addReview,
    createLink,
    transitionLink,
    removeLink,
    createChangeset,
    reviewChangeset,
    applyChangeset,
    createClarification,
    answerClarification,
    addEvidence,
    reviewSpec,
    listFindings,
    resolveFinding,
    reverse,
    sync,
    verify,
    impact,
    trace: traceItem,
    buildContext,
    exportSpeckit,
    importSpeckit,
    generateAgentFiles
  };
  Object.defineProperty(service, "actor", { value: who, enumerable: true });
  Object.defineProperty(service, "store", { value: store, enumerable: true });
  return Object.freeze(service);
}
