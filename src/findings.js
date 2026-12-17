// Finding identity and the repeat-run writer (specs/012-spec-review-findings data-model.md §4).
// Shared by review (spec 012) and sync (spec 014). recordFindings writes nothing itself: it returns the
// file entries and the new index, and the caller commits them inside its own store mutation.
import { createHash } from "node:crypto";
import { validateItem } from "./spec-schema.js";

export const FINDINGS_INDEX = "findings-index.json";
export const FINDINGS_INDEX_VERSION = 1;
export const SYSTEM_ACTOR = Object.freeze({ id: "speccraft", kind: "system" });

const HISTORY_LIMIT = 50;
const TITLE_MESSAGE_LIMIT = 80;

export function normalizeMessage(message) {
  return String(message ?? "").toLowerCase().replace(/\s+/g, " ").replace(/\d+/g, "#").trim();
}

export function findingFingerprint({ detector, targets, fingerprintKey, message }) {
  const key = fingerprintKey ?? normalizeMessage(message);
  const text = `${detector}|${[...targets].sort().join(",")}|${key}`;
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function indexFrom(findings) {
  const byFingerprint = {};
  for (const finding of [...findings].sort((a, b) => (a.id < b.id ? -1 : 1))) byFingerprint[finding.fingerprint] ??= finding.id;
  return { version: FINDINGS_INDEX_VERSION, byFingerprint };
}

function isIndex(value) {
  return value !== null && typeof value === "object" && value.version === FINDINGS_INDEX_VERSION &&
    value.byFingerprint !== null && typeof value.byFingerprint === "object" && !Array.isArray(value.byFingerprint);
}

// Reads `.spec/.cache/findings-index.json`; rebuilds it from items/finding/ when it is missing, unreadable,
// of another version, or out of step with the stored findings. `findings` may be passed when already listed.
export async function loadFindingsIndex(ctx, findings) {
  const stored = findings ?? (await ctx.store.listItems({ type: "finding" }));
  let cached = null;
  try {
    cached = await ctx.store.readCache(FINDINGS_INDEX);
  } catch {
    cached = null;
  }
  const inStep = isIndex(cached) &&
    Object.keys(cached.byFingerprint).length === stored.length &&
    stored.every((finding) => cached.byFingerprint[finding.fingerprint] === finding.id);
  return inStep ? cached : indexFrom(stored);
}

const sameList = (a = [], b = []) => a.length === b.length && a.every((value, index) => value === b[index]);

function historyEntry(at, actor, action, version, note) {
  const entry = { action, actor, at, version, changeset: null };
  if (note) entry.note = String(note).slice(0, 200);
  return entry;
}

function nextVersion(ctx, item, changes, action, { actor = ctx.actor, note } = {}) {
  const version = item.version + 1;
  return validateItem({
    ...item, ...changes, version, updatedAt: ctx.now, updatedBy: actor,
    history: [...(item.history ?? []), historyEntry(ctx.now, actor, action, version, note)].slice(-HISTORY_LIMIT)
  });
}

function draftFields(draft) {
  return {
    severity: draft.severity,
    statement: draft.message,
    suggestedFix: draft.suggestedFix,
    evidence: [...new Set(draft.evidence ?? [])]
  };
}

function createFinding(ctx, draft, fingerprint) {
  const fields = draftFields(draft);
  return validateItem({
    id: ctx.nextId("FIND"),
    type: "finding",
    title: `${draft.category}: ${draft.message.slice(0, TITLE_MESSAGE_LIMIT)}`,
    statement: fields.statement,
    status: "proposed",
    source: "inferred",
    confidence: draft.confidence ?? 0.6,
    version: 1,
    tags: [],
    evidence: fields.evidence,
    reviews: [],
    history: [historyEntry(ctx.now, ctx.actor, "create", 1, draft.detector)],
    category: draft.category,
    severity: fields.severity,
    targets: [...draft.targets],
    detector: draft.detector,
    suggestedFix: fields.suggestedFix,
    state: "open",
    resolution: null,
    resolutionRationale: null,
    fingerprint,
    createdAt: ctx.now,
    createdBy: ctx.actor,
    updatedAt: ctx.now,
    updatedBy: ctx.actor
  });
}

function differs(item, fields) {
  return item.severity !== fields.severity || item.statement !== fields.statement ||
    (item.suggestedFix ?? null) !== (fields.suggestedFix ?? null) || !sameList(item.evidence, fields.evidence);
}

// ctx: { now, actor, store, nextId }. scope: { detectors: string[], targets: string[] | null } (null = whole store).
// `run` names the caller in the auto-resolve rationale (review, sync). `stored`: the stored findings, in
// listItems({ type: "finding" }) order, when the caller has already listed them under the same lock (sync).
// Returns counts, `findings` ([{ item, change }] for every draft not suppressed), `files` and `index`.
export async function recordFindings(ctx, drafts, { scope, run = "review", stored: listed } = {}) {
  const detectors = new Set(scope?.detectors ?? []);
  const scopeTargets = scope?.targets === null || scope?.targets === undefined ? null : new Set(scope.targets);
  const stored = Array.isArray(listed) ? listed : await ctx.store.listItems({ type: "finding" });
  const index = await loadFindingsIndex(ctx, stored);
  const byId = new Map(stored.map((finding) => [finding.id, finding]));
  const byFingerprint = new Map(Object.entries(index.byFingerprint).map(([fingerprint, id]) => [fingerprint, byId.get(id)]));

  const counts = { created: 0, updated: 0, reopened: 0, unchanged: 0, suppressed: 0, autoResolved: 0 };
  const findings = [];
  const files = [];
  const matched = new Set();
  const resolved = [];

  for (const draft of drafts) {
    const fingerprint = findingFingerprint(draft);
    if (matched.has(fingerprint)) continue;
    matched.add(fingerprint);
    const existing = byFingerprint.get(fingerprint);
    if (!existing) {
      const item = createFinding(ctx, draft, fingerprint);
      byFingerprint.set(fingerprint, item);
      files.push({ kind: "item", value: item, expectedVersion: 0, action: "create" });
      findings.push({ item, change: "created" });
      counts.created += 1;
      continue;
    }
    const fields = draftFields(draft);
    if (existing.state === "resolved") {
      if (existing.resolution !== "fixed") {
        counts.suppressed += 1;
        continue;
      }
      const item = nextVersion(ctx, existing, { ...fields, state: "open", resolution: null, resolutionRationale: null }, "reopen");
      files.push({ kind: "item", value: item, expectedVersion: existing.version, action: "update" });
      findings.push({ item, change: "reopened" });
      counts.reopened += 1;
    } else if (differs(existing, fields)) {
      const item = nextVersion(ctx, existing, fields, "update");
      files.push({ kind: "item", value: item, expectedVersion: existing.version, action: "update" });
      findings.push({ item, change: "updated" });
      counts.updated += 1;
    } else {
      findings.push({ item: existing, change: "unchanged" });
      counts.unchanged += 1;
    }
  }

  for (const finding of stored) {
    if (finding.state !== "open" || matched.has(finding.fingerprint) || !detectors.has(finding.detector)) continue;
    // A doc: target is in scope only when the run lists it: a whole-store run does not read documents.
    const inScope = (target) => (scopeTargets ? scopeTargets.has(target) : !target.startsWith("doc:"));
    if (!finding.targets.every(inScope)) continue;
    const item = nextVersion(ctx, finding, {
      state: "resolved", resolution: "fixed", resolutionRationale: `Not detected by ${run} run at ${ctx.now}`
    }, "resolve", { actor: SYSTEM_ACTOR, note: "fixed" });
    files.push({ kind: "item", value: item, expectedVersion: finding.version, action: "update" });
    resolved.push(item);
    counts.autoResolved += 1;
  }

  const nextIndex = indexFrom([...byFingerprint.values()]);
  return { ...counts, findings, resolved, files, index: nextIndex };
}
