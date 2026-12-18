// Shapes and validation rules for files under `.spec/` (specs/008-spec-store/data-model.md).
// Validators collect every failure and throw one SpecError VALIDATION_FAILED with details.fields.
import { KNOWLEDGE_RELATIONSHIP_TYPES } from "./knowledge-graph.js";
import { SpecError } from "./spec-errors.js";

export const SCHEMA_VERSION = 1;
export const ITEM_TYPES = Object.freeze(["requirement", "rule", "workflow", "entity", "actor", "api",
  "data-contract", "test-spec", "decision", "clarification", "evidence", "finding"]);
export const PREFIXES = Object.freeze({ requirement: "REQ", rule: "RULE", workflow: "WF", entity: "ENT",
  actor: "ACT", api: "API", "data-contract": "DATA", "test-spec": "TEST", decision: "ADR",
  clarification: "CLAR", evidence: "EVD", finding: "FIND", link: "LINK", changeset: "CS" });
export const STATUSES = Object.freeze(["draft", "proposed", "approved", "deprecated", "rejected"]);
export const SOURCES = Object.freeze(["human", "imported", "inferred", "reverse-engineered"]);
export const ACTOR_KINDS = Object.freeze(["human", "agent", "system"]);
export const LINK_STATUSES = Object.freeze(["proposed", "approved", "rejected"]);
export const CHANGESET_STATUSES = Object.freeze(["open", "applied", "rejected", "conflicted"]);
export const ID_PATTERN = /^(REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND|LINK|CS)-(\d{4,})$/;
export const CODE_REF_PATTERN = /^code:[^\s#]+(#[A-Za-z0-9_$.<>-]+)?$/;
export const DOC_REF_PATTERN = /^doc:[^\s#]+(#[A-Za-z0-9_.-]+)?$/;

const TYPE_BY_PREFIX = Object.freeze(Object.fromEntries(Object.entries(PREFIXES).map(([type, prefix]) => [prefix, type])));
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const REVIEW_VERDICTS = ["approve", "request-changes", "reject", "comment"];
const HISTORY_ACTIONS = ["create", "update", "propose", "approve", "reject", "deprecate", "rework", "review",
  "changeset-apply", "resolve", "reopen"];
const AGENT_PERMISSIONS = ["read", "propose", "review"];
const AGENT_ID_PATTERN = /^(human|agent):[A-Za-z0-9._@-]{1,64}$/;
const DEFAULT_LIST_MAX = 100;
const DEFAULT_STRING_MAX = 2000;

// ---------- IDs ----------

export function formatId(prefix, n) {
  if (!Object.hasOwn(TYPE_BY_PREFIX, prefix)) throw new TypeError(`Unknown ID prefix: ${prefix}`);
  if (!Number.isSafeInteger(n) || n < 1) throw new TypeError(`ID number must be a positive integer: ${n}`);
  return `${prefix}-${String(n).padStart(4, "0")}`;
}

export function parseId(id) {
  if (typeof id !== "string") return null;
  const match = ID_PATTERN.exec(id);
  if (!match) return null;
  const digits = match[2];
  // Leading zeros are only allowed as padding up to four digits.
  if (digits.length > 4 && digits.startsWith("0")) return null;
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return { prefix: match[1], n, type: TYPE_BY_PREFIX[match[1]] };
}

export function typeForId(id) {
  return parseId(id)?.type ?? null;
}

// Sorting thousands of items calls compareIds tens of thousands of times; parsing each ID once keeps it cheap.
const SORT_KEYS = new Map();
const SORT_KEY_LIMIT = 200_000;

function sortKey(id) {
  if (typeof id !== "string") return null;
  let key = SORT_KEYS.get(id);
  if (key === undefined) {
    const parsed = parseId(id);
    key = parsed ? { prefix: parsed.prefix, n: parsed.n } : null;
    if (SORT_KEYS.size >= SORT_KEY_LIMIT) SORT_KEYS.clear();
    SORT_KEYS.set(id, key);
  }
  return key;
}

export function compareIds(a, b) {
  const left = sortKey(a);
  const right = sortKey(b);
  if (!left || !right) return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  if (left.prefix !== right.prefix) return left.prefix < right.prefix ? -1 : 1;
  return left.n - right.n;
}

function isItemId(value) {
  const parsed = parseId(value);
  return Boolean(parsed) && parsed.prefix !== "LINK" && parsed.prefix !== "CS";
}

// ---------- failure collection ----------

class Collector {
  constructor() {
    this.fields = [];
  }

  fail(path, rule, message) {
    this.fields.push({ path, rule, message });
    return false;
  }

  throwIfFailed(label, extra = {}) {
    if (this.fields.length === 0) return;
    throw new SpecError("VALIDATION_FAILED", `${label} is invalid`, { ...extra, fields: this.fields });
  }
}

const join = (base, key) => (base ? `${base}.${key}` : key);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function checkString(c, value, path, { min = 0, max = DEFAULT_STRING_MAX, trim = false, pattern } = {}) {
  if (typeof value !== "string") return c.fail(path, "type", "must be a string");
  const length = (trim ? value.trim() : value).length;
  if (length < min) return c.fail(path, min === 1 ? "required" : "minLength", `must have at least ${min} characters`);
  if (length > max) return c.fail(path, "maxLength", `must have at most ${max} characters`);
  if (pattern && !pattern.test(value)) return c.fail(path, "pattern", "has an invalid format");
  return true;
}

function field(c, object, key, base, { required = false, nullable = false, check }) {
  const path = join(base, key);
  const value = object[key];
  if (value === undefined) return required ? c.fail(path, "required", "is required") : true;
  if (value === null) {
    if (nullable) return true;
    return required ? c.fail(path, "required", "is required") : c.fail(path, "type", "must not be null");
  }
  return check(value, path);
}

function checkEnum(c, value, path, values) {
  if (!values.includes(value)) return c.fail(path, "enum", `must be one of: ${values.join(", ")}`);
  return true;
}

function checkInteger(c, value, path, { min, max } = {}) {
  if (!Number.isInteger(value)) return c.fail(path, "type", "must be an integer");
  if (min !== undefined && value < min) return c.fail(path, "min", `must be at least ${min}`);
  if (max !== undefined && value > max) return c.fail(path, "max", `must be at most ${max}`);
  return true;
}

function checkBoolean(c, value, path) {
  return typeof value === "boolean" ? true : c.fail(path, "type", "must be a boolean");
}

function checkTimestamp(c, value, path) {
  if (typeof value !== "string") return c.fail(path, "type", "must be a string");
  if (!TIMESTAMP_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    return c.fail(path, "pattern", "must be an ISO 8601 UTC timestamp with milliseconds");
  }
  return true;
}

function checkArray(c, value, path, { min = 0, max = DEFAULT_LIST_MAX, unique = false, uniqueBy, each } = {}) {
  if (!Array.isArray(value)) return c.fail(path, "type", "must be an array");
  if (value.length < min) return c.fail(path, min === 1 ? "required" : "minLength", `must have at least ${min} entries`);
  if (value.length > max) return c.fail(path, "maxItems", `must have at most ${max} entries`);
  if (each) value.forEach((entry, index) => each(entry, `${path}[${index}]`));
  const keyOf = uniqueBy ?? (unique ? (entry) => entry : null);
  if (keyOf) {
    const seen = new Set();
    value.forEach((entry, index) => {
      const key = keyOf(entry);
      if (key === undefined || key === null || (typeof key === "object")) return;
      if (seen.has(key)) c.fail(uniqueBy ? `${path}[${index}]` : path, "unique", `duplicate value ${JSON.stringify(key)}`);
      seen.add(key);
    });
  }
  return true;
}

function checkUnknown(c, object, allowed, base = "") {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) c.fail(join(base, key), "unknown", "is not an allowed field");
  }
}

function checkActor(c, value, path) {
  if (!isObject(value)) return c.fail(path, "type", "must be an actor object");
  field(c, value, "id", path, { required: true, check: (v, p) => {
    if (!checkString(c, v, p, { min: 1, max: 100 })) return false;
    return CONTROL_CHARS.test(v) ? c.fail(p, "pattern", "must not contain control characters") : true;
  } });
  field(c, value, "kind", path, { required: true, check: (v, p) => checkEnum(c, v, p, ACTOR_KINDS) });
  return true;
}

function checkReview(c, value, path) {
  if (!isObject(value)) return c.fail(path, "type", "must be a review object");
  field(c, value, "reviewer", path, { required: true, check: (v, p) => checkActor(c, v, p) });
  field(c, value, "verdict", path, { required: true, check: (v, p) => checkEnum(c, v, p, REVIEW_VERDICTS) });
  field(c, value, "comment", path, { check: (v, p) => checkString(c, v, p, { max: 2000 }) });
  field(c, value, "at", path, { required: true, check: (v, p) => checkTimestamp(c, v, p) });
  field(c, value, "advisory", path, { required: true, check: (v, p) => {
    if (!checkBoolean(c, v, p)) return false;
    if (isObject(value.reviewer) && value.reviewer.kind !== "human" && v !== true) {
      return c.fail(p, "consistency", "must be true for a non-human reviewer");
    }
    return true;
  } });
  return true;
}

function checkHistoryEntry(c, value, path) {
  if (!isObject(value)) return c.fail(path, "type", "must be a history object");
  field(c, value, "version", path, { required: true, check: (v, p) => checkInteger(c, v, p, { min: 1 }) });
  field(c, value, "at", path, { required: true, check: (v, p) => checkTimestamp(c, v, p) });
  field(c, value, "actor", path, { required: true, check: (v, p) => checkActor(c, v, p) });
  field(c, value, "action", path, { required: true, check: (v, p) => checkEnum(c, v, p, HISTORY_ACTIONS) });
  field(c, value, "changeset", path, { nullable: true, check: (v, p) => (parseId(v)?.prefix === "CS" ? true : c.fail(p, "pattern", "must be a CS ID or null")) });
  field(c, value, "note", path, { check: (v, p) => checkString(c, v, p, { max: 200 }) });
  return true;
}

function checkEvidenceIds(c, value, path) {
  return checkArray(c, value, path, { max: 100, unique: true, each: (entry, p) => {
    if (parseId(entry)?.prefix !== "EVD") c.fail(p, "pattern", "must be an EVD ID");
  } });
}

function checkConfidence(c, object, base = "") {
  field(c, object, "confidence", base, { required: true, check: (v, p) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return c.fail(p, "type", "must be a number");
    if (v < 0) return c.fail(p, "min", "must be at least 0");
    if (v > 1) return c.fail(p, "max", "must be at most 1");
    if (object.source !== "human" && object.status !== "approved" && v > 0.8) {
      return c.fail(p, "max", "must be at most 0.8 for unapproved non-human knowledge");
    }
    return true;
  } });
}

function checkEnvelopeMeta(c, object) {
  field(c, object, "version", "", { required: true, check: (v, p) => checkInteger(c, v, p, { min: 1 }) });
  field(c, object, "createdAt", "", { required: true, check: (v, p) => checkTimestamp(c, v, p) });
  field(c, object, "updatedAt", "", { required: true, check: (v, p) => {
    if (!checkTimestamp(c, v, p)) return false;
    if (typeof object.createdAt === "string" && TIMESTAMP_PATTERN.test(object.createdAt) && v < object.createdAt) {
      return c.fail(p, "consistency", "must not be earlier than createdAt");
    }
    return true;
  } });
  field(c, object, "createdBy", "", { required: true, check: (v, p) => checkActor(c, v, p) });
  field(c, object, "updatedBy", "", { required: true, check: (v, p) => checkActor(c, v, p) });
}

function checkIdField(c, object, expectedPrefix) {
  field(c, object, "id", "", { required: true, check: (v, p) => {
    const parsed = parseId(v);
    if (!parsed) return c.fail(p, "pattern", "must be an ID like REQ-0001");
    if (expectedPrefix && parsed.prefix !== expectedPrefix) {
      return c.fail(p, "consistency", `prefix must be ${expectedPrefix}`);
    }
    return true;
  } });
}

function checkRelativePath(c, value, path) {
  if (!checkString(c, value, path, { min: 1, max: 1000 })) return false;
  const bad = value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value) ||
    value.split("/").some((segment) => segment === "" || segment === "." || segment === "..") ||
    CONTROL_CHARS.test(value);
  return bad ? c.fail(path, "pattern", "must be a repository-relative path with forward slashes and no '..'") : true;
}

// ---------- type-specific item fields ----------

const gwt = (c, idPattern) => (entry, path) => {
  if (!isObject(entry)) return c.fail(path, "type", "must be an object");
  field(c, entry, "id", path, { required: true, check: (v, p) => checkString(c, v, p, { min: 1, max: 20, pattern: idPattern }) });
  for (const key of ["given", "when", "then"]) {
    field(c, entry, key, path, { required: true, check: (v, p) => checkString(c, v, p, { min: 1, max: 1000 }) });
  }
  return true;
};

const stringList = (c, options = {}) => (value, path) => checkArray(c, value, path, {
  ...options,
  each: (entry, p) => checkString(c, entry, p, { min: 1, max: options.itemMax ?? DEFAULT_STRING_MAX })
});

const TYPE_FIELDS = {
  requirement: {
    kind: { required: true, enum: ["functional", "non-functional", "constraint", "integration", "compliance"] },
    priority: { required: true, enum: ["low", "medium", "high", "critical"] },
    rationale: { string: {} },
    actors: { custom: (c) => stringList(c, { unique: true, itemMax: 100 }) },
    preconditions: { custom: (c) => stringList(c) },
    postconditions: { custom: (c) => stringList(c) },
    acceptanceCriteria: { custom: (c) => (v, p) => checkArray(c, v, p, { uniqueBy: (e) => e?.id, each: gwt(c, /^AC-\d+$/) }) }
  },
  rule: {
    ruleKind: { required: true, enum: ["validation", "calculation", "authorization", "constraint", "policy"] },
    condition: { required: true, string: { min: 1 } },
    consequence: { required: true, string: { min: 1 } },
    exceptions: { custom: (c) => stringList(c) }
  },
  workflow: {
    states: { required: true, custom: (c) => (v, p) => checkArray(c, v, p, { min: 1, max: 100, uniqueBy: (e) => e?.id, each: (entry, ep) => {
      if (!isObject(entry)) return c.fail(ep, "type", "must be an object");
      field(c, entry, "id", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 60, pattern: /^[A-Z][A-Z0-9_]{0,59}$/ }) });
      field(c, entry, "name", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 100 }) });
      field(c, entry, "terminal", ep, { check: (s, sp) => checkBoolean(c, s, sp) });
      return true;
    } }) },
    initialState: { required: true, string: { min: 1, max: 60 } },
    transitions: { custom: (c) => (v, p) => checkArray(c, v, p, { each: (entry, ep) => {
      if (!isObject(entry)) return c.fail(ep, "type", "must be an object");
      field(c, entry, "from", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 60 }) });
      field(c, entry, "to", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 60 }) });
      field(c, entry, "trigger", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 200 }) });
      field(c, entry, "guard", ep, { check: (s, sp) => checkString(c, s, sp) });
      return true;
    } }) }
  },
  entity: {
    attributes: { custom: (c) => (v, p) => checkArray(c, v, p, { uniqueBy: (e) => e?.name, each: (entry, ep) => {
      if (!isObject(entry)) return c.fail(ep, "type", "must be an object");
      field(c, entry, "name", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 100, pattern: /^[A-Za-z_][A-Za-z0-9_]{0,99}$/ }) });
      field(c, entry, "type", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 100 }) });
      field(c, entry, "required", ep, { check: (s, sp) => checkBoolean(c, s, sp) });
      field(c, entry, "description", ep, { check: (s, sp) => checkString(c, s, sp) });
      return true;
    } }) },
    identifiers: { custom: (c) => stringList(c, { unique: true, itemMax: 100 }) }
  },
  actor: {
    actorKind: { required: true, enum: ["person", "role", "system", "external"] },
    permissions: { custom: (c) => stringList(c, { itemMax: 200 }) }
  },
  api: {
    method: { required: true, enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] },
    path: { required: true, string: { min: 1, max: 500, pattern: /^\/\S*$/ } },
    request: { custom: (c) => (v, p) => {
      if (!isObject(v)) return c.fail(p, "type", "must be an object");
      checkUnknown(c, v, new Set(["contentType", "schemaRef"]), p);
      field(c, v, "contentType", p, { check: (s, sp) => checkString(c, s, sp, { min: 1, max: 200 }) });
      field(c, v, "schemaRef", p, { check: (s, sp) => (parseId(s)?.prefix === "DATA" ? true : c.fail(sp, "pattern", "must be a DATA ID")) });
      return true;
    } },
    responses: { custom: (c) => (v, p) => checkArray(c, v, p, { uniqueBy: (e) => e?.status, each: (entry, ep) => {
      if (!isObject(entry)) return c.fail(ep, "type", "must be an object");
      field(c, entry, "status", ep, { required: true, check: (s, sp) => checkInteger(c, s, sp, { min: 100, max: 599 }) });
      field(c, entry, "description", ep, { check: (s, sp) => checkString(c, s, sp) });
      field(c, entry, "schemaRef", ep, { check: (s, sp) => (parseId(s)?.prefix === "DATA" ? true : c.fail(sp, "pattern", "must be a DATA ID")) });
      return true;
    } }) },
    authorization: { string: {} }
  },
  "data-contract": {
    format: { required: true, enum: ["json-schema", "openapi-component", "free-text"] },
    schema: { required: true, custom: (c, item) => (v, p) => {
      const wantsObject = item.format === "json-schema" || item.format === "openapi-component";
      if (wantsObject ? !isObject(v) : typeof v !== "string") {
        return c.fail(p, "consistency", wantsObject ? "must be an object for this format" : "must be a string for this format");
      }
      let size;
      try {
        size = Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v), "utf8");
      } catch {
        return c.fail(p, "type", "must be serializable");
      }
      return size > 64 * 1024 ? c.fail(p, "maxLength", "must be at most 64 KB") : true;
    } },
    schemaVersion: { string: { min: 1, max: 50 } }
  },
  "test-spec": {
    level: { required: true, enum: ["unit", "integration", "e2e", "manual"] },
    scenarios: { required: true, custom: (c) => (v, p) => checkArray(c, v, p, { min: 1, max: 100, uniqueBy: (e) => e?.id, each: gwt(c, /^SC-\d+$/) }) },
    codeRefs: { custom: (c) => (v, p) => checkArray(c, v, p, { each: (entry, ep) => checkString(c, entry, ep, { min: 1, max: 1000, pattern: CODE_REF_PATTERN }) }) }
  },
  decision: {
    context: { required: true, string: { min: 1 } },
    decision: { required: true, string: { min: 1 } },
    consequences: { string: {} },
    alternatives: { custom: (c) => (v, p) => checkArray(c, v, p, { each: (entry, ep) => {
      if (!isObject(entry)) return c.fail(ep, "type", "must be an object");
      field(c, entry, "option", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 1000 }) });
      field(c, entry, "reason", ep, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 1000 }) });
      return true;
    } }) },
    decidedAt: { custom: (c) => (v, p) => checkString(c, v, p, { min: 10, max: 10, pattern: DATE_PATTERN }) && (Number.isNaN(Date.parse(v)) ? c.fail(p, "pattern", "must be a real date") : true) }
  },
  clarification: {
    target: { required: true, custom: (c) => (v, p) => (isItemId(v) ? true : c.fail(p, "pattern", "must be an item ID")) },
    question: { required: true, string: { min: 1, max: 2000 } },
    answer: { nullable: true, string: {} },
    state: { required: true, enum: ["open", "answered", "withdrawn"] },
    answeredBy: { nullable: true, custom: (c) => (v, p) => checkActor(c, v, p) },
    answeredAt: { nullable: true, custom: (c) => (v, p) => checkTimestamp(c, v, p) }
  },
  evidence: {
    kind: { required: true, enum: ["code", "test", "doc", "human-note", "llm"] },
    locator: { required: true, custom: (c, item) => (v, p) => {
      if (!isObject(v)) return c.fail(p, "type", "must be an object");
      checkUnknown(c, v, new Set(["path", "startLine", "endLine", "symbol", "url"]), p);
      const needsLines = ["code", "test", "doc"].includes(item.kind);
      field(c, v, "path", p, { required: needsLines, check: (s, sp) => checkRelativePath(c, s, sp) });
      field(c, v, "startLine", p, { required: needsLines, check: (s, sp) => checkInteger(c, s, sp, { min: 1 }) });
      field(c, v, "endLine", p, { required: needsLines, check: (s, sp) => {
        if (!checkInteger(c, s, sp, { min: 1 })) return false;
        if (Number.isInteger(v.startLine) && s < v.startLine) return c.fail(sp, "consistency", "must not be before startLine");
        return true;
      } });
      field(c, v, "symbol", p, { check: (s, sp) => checkString(c, s, sp, { min: 1, max: 200 }) });
      field(c, v, "url", p, { check: (s, sp) => checkString(c, s, sp, { min: 1, max: 2000 }) });
      return true;
    } },
    excerpt: { required: true, string: { max: 500 } },
    contentHash: { custom: (c) => (v, p) => checkString(c, v, p, { min: 1, max: 71, pattern: HASH_PATTERN }) },
    capturedAt: { required: true, custom: (c) => (v, p) => checkTimestamp(c, v, p) }
  },
  finding: {
    category: { required: true, string: { min: 1, max: 60 } },
    severity: { required: true, enum: ["info", "low", "medium", "high", "critical"] },
    targets: { required: true, custom: (c) => (v, p) => checkArray(c, v, p, { min: 1, max: 20, each: (entry, ep) => {
      const ok = typeof entry === "string" && (ID_PATTERN.test(entry) || CODE_REF_PATTERN.test(entry) || DOC_REF_PATTERN.test(entry));
      return ok ? true : c.fail(ep, "pattern", "must be an ID, code ref or doc ref");
    } }) },
    detector: { required: true, string: { min: 1, max: 200 } },
    suggestedFix: { string: {} },
    state: { required: true, enum: ["open", "resolved"] },
    resolution: { nullable: true, enum: ["fixed", "accepted-risk", "false-positive"] },
    resolutionRationale: { nullable: true, string: {} },
    fingerprint: { required: true, string: { min: 1, max: 71, pattern: HASH_PATTERN } }
  }
};

const COMMON_ITEM_FIELDS = ["id", "type", "title", "statement", "status", "source", "confidence", "version", "tags",
  "evidence", "reviews", "history", "createdAt", "updatedAt", "createdBy", "updatedBy"];

function checkTypeFields(c, item, specs) {
  for (const [key, spec] of Object.entries(specs)) {
    let check;
    if (spec.enum) check = (v, p) => checkEnum(c, v, p, spec.enum);
    else if (spec.string) check = (v, p) => checkString(c, v, p, spec.string);
    else check = spec.custom(c, item);
    field(c, item, key, "", { required: Boolean(spec.required), nullable: Boolean(spec.nullable), check });
  }
}

function checkTypeConsistency(c, item) {
  if (item.type === "workflow" && Array.isArray(item.states)) {
    const ids = new Set(item.states.filter(isObject).map((state) => state.id));
    const terminal = new Set(item.states.filter((state) => isObject(state) && state.terminal === true).map((state) => state.id));
    if (terminal.size === 0) c.fail("states", "consistency", "at least one state must be terminal");
    if (typeof item.initialState === "string" && !ids.has(item.initialState)) {
      c.fail("initialState", "reference", "must name a state");
    }
    if (Array.isArray(item.transitions)) {
      item.transitions.forEach((transition, index) => {
        if (!isObject(transition)) return;
        if (typeof transition.from === "string" && !ids.has(transition.from)) c.fail(`transitions[${index}].from`, "reference", "must name a state");
        else if (terminal.has(transition.from)) c.fail(`transitions[${index}].from`, "consistency", "must not be a terminal state");
        if (typeof transition.to === "string" && !ids.has(transition.to)) c.fail(`transitions[${index}].to`, "reference", "must name a state");
      });
    }
  }
  if (item.type === "entity" && Array.isArray(item.identifiers) && Array.isArray(item.attributes)) {
    const names = new Set(item.attributes.filter(isObject).map((attribute) => attribute.name));
    item.identifiers.forEach((name, index) => {
      if (typeof name === "string" && !names.has(name)) c.fail(`identifiers[${index}]`, "reference", "must name an attribute");
    });
  }
  if (item.type === "evidence" && isObject(item.locator) && item.locator.path !== undefined && item.contentHash === undefined) {
    c.fail("contentHash", "required", "is required when locator.path is set");
  }
  if (item.type === "clarification" && item.state === "answered") {
    for (const key of ["answer", "answeredBy", "answeredAt"]) {
      if (item[key] === null || item[key] === undefined) c.fail(key, "consistency", "is required when state is answered");
    }
  }
  if (item.type === "finding" && item.state === "resolved") {
    for (const key of ["resolution", "resolutionRationale"]) {
      if (item[key] === null || item[key] === undefined) c.fail(key, "consistency", "is required when state is resolved");
    }
  }
}

// ---------- validators ----------

export function validateItem(item) {
  const c = new Collector();
  if (!isObject(item)) {
    c.fail("", "type", "item must be an object");
    c.throwIfFailed("Item");
  }
  const typeKnown = ITEM_TYPES.includes(item.type);
  field(c, item, "type", "", { required: true, check: (v, p) => checkEnum(c, v, p, ITEM_TYPES) });
  checkIdField(c, item, typeKnown ? PREFIXES[item.type] : null);
  field(c, item, "title", "", { required: true, check: (v, p) => checkString(c, v, p, { min: 1, max: 200, trim: true }) });
  field(c, item, "statement", "", { required: true, check: (v, p) => checkString(c, v, p, { min: 1, max: 4000, trim: true }) });
  field(c, item, "status", "", { required: true, check: (v, p) => checkEnum(c, v, p, STATUSES) });
  field(c, item, "source", "", { required: true, check: (v, p) => checkEnum(c, v, p, SOURCES) });
  checkConfidence(c, item);
  checkEnvelopeMeta(c, item);
  field(c, item, "tags", "", { check: (v, p) => checkArray(c, v, p, { max: 20, unique: true, each: (entry, ep) => checkString(c, entry, ep, { min: 1, max: 40, pattern: TAG_PATTERN }) }) });
  field(c, item, "evidence", "", { check: (v, p) => checkEvidenceIds(c, v, p) });
  field(c, item, "reviews", "", { check: (v, p) => checkArray(c, v, p, { max: 200, each: (entry, ep) => checkReview(c, entry, ep) }) });
  field(c, item, "history", "", { check: (v, p) => checkArray(c, v, p, { max: 50, each: (entry, ep) => checkHistoryEntry(c, entry, ep) }) });

  if (typeKnown) {
    checkTypeFields(c, item, TYPE_FIELDS[item.type]);
    checkTypeConsistency(c, item);
    checkUnknown(c, item, new Set([...COMMON_ITEM_FIELDS, ...Object.keys(TYPE_FIELDS[item.type])]));
  }
  c.throwIfFailed("Item", typeof item.id === "string" ? { id: item.id } : {});
  return item;
}

function checkEndpoint(c, value, path) {
  if (typeof value !== "string") return c.fail(path, "type", "must be a string");
  if (!isItemId(value) && !CODE_REF_PATTERN.test(value)) return c.fail(path, "pattern", "must be an item ID or code ref");
  return true;
}

const LINK_FIELDS = new Set(["id", "from", "to", "type", "status", "source", "confidence", "evidence", "rationale",
  "version", "createdAt", "updatedAt", "createdBy", "updatedBy"]);

export function validateLink(link) {
  const c = new Collector();
  if (!isObject(link)) {
    c.fail("", "type", "link must be an object");
    c.throwIfFailed("Link");
  }
  checkIdField(c, link, "LINK");
  const fromOk = field(c, link, "from", "", { required: true, check: (v, p) => checkEndpoint(c, v, p) });
  const toOk = field(c, link, "to", "", { required: true, check: (v, p) => checkEndpoint(c, v, p) });
  if (fromOk && toOk && link.from !== undefined && link.to !== undefined) {
    if (!isItemId(link.from) && !isItemId(link.to)) c.fail("from", "consistency", "at least one side must be an item ID");
    else if (link.from === link.to) c.fail("to", "consistency", "must differ from from");
  }
  field(c, link, "type", "", { required: true, check: (v, p) => checkEnum(c, v, p, KNOWLEDGE_RELATIONSHIP_TYPES) });
  field(c, link, "status", "", { required: true, check: (v, p) => checkEnum(c, v, p, LINK_STATUSES) });
  field(c, link, "source", "", { required: true, check: (v, p) => checkEnum(c, v, p, SOURCES) });
  checkConfidence(c, link);
  field(c, link, "evidence", "", { check: (v, p) => checkEvidenceIds(c, v, p) });
  field(c, link, "rationale", "", { check: (v, p) => checkString(c, v, p, { max: 2000 }) });
  checkEnvelopeMeta(c, link);
  checkUnknown(c, link, LINK_FIELDS);
  c.throwIfFailed("Link", typeof link.id === "string" ? { id: link.id } : {});
  return link;
}

const CHANGESET_FIELDS = new Set(["id", "title", "rationale", "status", "operations", "reviews", "appliedAt", "appliedBy",
  "conflicts", "version", "createdAt", "updatedAt", "createdBy", "updatedBy"]);
const OPERATION_TYPES = ["create", "update", "deprecate", "link", "unlink"];

function checkOperation(c, op, path) {
  if (!isObject(op)) return c.fail(path, "type", "must be an object");
  if (!field(c, op, "op", path, { required: true, check: (v, p) => checkEnum(c, v, p, OPERATION_TYPES) })) return false;
  const target = (prefixCheck) => field(c, op, "target", path, { required: true, check: (v, p) => (prefixCheck(v) ? true : c.fail(p, "pattern", "must be a valid target ID")) });
  const baseVersion = () => field(c, op, "baseVersion", path, { required: true, check: (v, p) => checkInteger(c, v, p, { min: 1 }) });
  switch (op.op) {
    case "create":
      field(c, op, "item", path, { required: true, check: (v, p) => {
        if (!isObject(v)) return c.fail(p, "type", "must be an object");
        field(c, v, "type", p, { required: true, check: (t, tp) => checkEnum(c, t, tp, ITEM_TYPES) });
        for (const key of ["id", "version", "createdAt", "updatedAt"]) {
          if (v[key] !== undefined) c.fail(join(p, key), "forbidden", "is assigned when the change set is applied");
        }
        return true;
      } });
      break;
    case "update":
      target(isItemId);
      baseVersion();
      field(c, op, "patch", path, { required: true, check: (v, p) => (isObject(v) ? true : c.fail(p, "type", "must be an object")) });
      break;
    case "deprecate":
      target(isItemId);
      baseVersion();
      field(c, op, "reason", path, { required: true, check: (v, p) => checkString(c, v, p, { min: 1 }) });
      break;
    case "link":
      field(c, op, "link", path, { required: true, check: (v, p) => {
        if (!isObject(v)) return c.fail(p, "type", "must be an object");
        field(c, v, "from", p, { required: true, check: (s, sp) => checkEndpoint(c, s, sp) });
        field(c, v, "to", p, { required: true, check: (s, sp) => checkEndpoint(c, s, sp) });
        field(c, v, "type", p, { required: true, check: (s, sp) => checkEnum(c, s, sp, KNOWLEDGE_RELATIONSHIP_TYPES) });
        field(c, v, "evidence", p, { check: (s, sp) => checkEvidenceIds(c, s, sp) });
        field(c, v, "rationale", p, { check: (s, sp) => checkString(c, s, sp, { max: 2000 }) });
        return true;
      } });
      break;
    case "unlink":
      target((v) => parseId(v)?.prefix === "LINK");
      baseVersion();
      break;
    default:
      break;
  }
  return true;
}

export function validateChangeset(changeset) {
  const c = new Collector();
  if (!isObject(changeset)) {
    c.fail("", "type", "change set must be an object");
    c.throwIfFailed("Change set");
  }
  checkIdField(c, changeset, "CS");
  field(c, changeset, "title", "", { required: true, check: (v, p) => checkString(c, v, p, { min: 1, max: 200, trim: true }) });
  field(c, changeset, "rationale", "", { required: true, check: (v, p) => checkString(c, v, p, { min: 1, max: 2000, trim: true }) });
  field(c, changeset, "status", "", { required: true, check: (v, p) => checkEnum(c, v, p, CHANGESET_STATUSES) });
  field(c, changeset, "operations", "", { required: true, check: (v, p) => checkArray(c, v, p, { min: 1, max: 100, each: (entry, ep) => checkOperation(c, entry, ep) }) });
  field(c, changeset, "reviews", "", { check: (v, p) => checkArray(c, v, p, { max: 200, each: (entry, ep) => checkReview(c, entry, ep) }) });
  field(c, changeset, "appliedAt", "", { nullable: true, check: (v, p) => {
    if (!checkTimestamp(c, v, p)) return false;
    return changeset.status === "applied" ? true : c.fail(p, "consistency", "must be null unless status is applied");
  } });
  field(c, changeset, "appliedBy", "", { nullable: true, check: (v, p) => {
    if (!checkActor(c, v, p)) return false;
    return changeset.status === "applied" ? true : c.fail(p, "consistency", "must be null unless status is applied");
  } });
  field(c, changeset, "conflicts", "", { check: (v, p) => {
    const ok = checkArray(c, v, p, { each: (entry, ep) => {
      if (!isObject(entry)) return c.fail(ep, "type", "must be an object");
      field(c, entry, "target", ep, { required: true, check: (s, sp) => (parseId(s) ? true : c.fail(sp, "pattern", "must be an ID")) });
      field(c, entry, "baseVersion", ep, { required: true, check: (s, sp) => checkInteger(c, s, sp, { min: 1 }) });
      field(c, entry, "currentVersion", ep, { required: true, nullable: true, check: (s, sp) => checkInteger(c, s, sp, { min: 0 }) });
      return true;
    } });
    if (ok && v.length > 0 && changeset.status !== "conflicted") return c.fail(p, "consistency", "must be empty unless status is conflicted");
    return ok;
  } });
  checkEnvelopeMeta(c, changeset);
  checkUnknown(c, changeset, CHANGESET_FIELDS);
  c.throwIfFailed("Change set", typeof changeset.id === "string" ? { id: changeset.id } : {});
  return changeset;
}

const PROJECT_FIELDS = new Set(["schemaVersion", "name", "createdAt", "counters", "settings"]);

export function defaultProjectSettings() {
  return { defaultBudget: 4000, scan: { maxFiles: 10000, maxFileBytes: 512000 } };
}

export function validateProject(project) {
  const c = new Collector();
  if (!isObject(project)) {
    c.fail("", "type", "project must be an object");
    c.throwIfFailed("Project");
  }
  field(c, project, "schemaVersion", "", { required: true, check: (v, p) => checkEnum(c, v, p, [SCHEMA_VERSION]) });
  field(c, project, "name", "", { required: true, check: (v, p) => checkString(c, v, p, { min: 1, max: 100, trim: true }) });
  field(c, project, "createdAt", "", { required: true, check: (v, p) => checkTimestamp(c, v, p) });
  field(c, project, "counters", "", { required: true, check: (v, p) => {
    if (!isObject(v)) return c.fail(p, "type", "must be an object");
    const prefixes = Object.values(PREFIXES);
    for (const prefix of prefixes) {
      field(c, v, prefix, p, { required: true, check: (n, np) => checkInteger(c, n, np, { min: 0 }) });
    }
    checkUnknown(c, v, new Set(prefixes), p);
    return true;
  } });
  field(c, project, "settings", "", { check: (v, p) => {
    if (!isObject(v)) return c.fail(p, "type", "must be an object");
    field(c, v, "defaultBudget", p, { check: (n, np) => checkInteger(c, n, np, { min: 256, max: 200000 }) });
    field(c, v, "scan", p, { check: (scan, sp) => {
      if (!isObject(scan)) return c.fail(sp, "type", "must be an object");
      field(c, scan, "maxFiles", sp, { check: (n, np) => checkInteger(c, n, np, { min: 1, max: 100000 }) });
      field(c, scan, "maxFileBytes", sp, { check: (n, np) => checkInteger(c, n, np, { min: 1024, max: 10485760 }) });
      return true;
    } });
    return true;
  } });
  checkUnknown(c, project, PROJECT_FIELDS);
  c.throwIfFailed("Project");
  return project;
}

function findTokenKeys(value, path, found) {
  if (Array.isArray(value)) value.forEach((entry, index) => findTokenKeys(entry, `${path}[${index}]`, found));
  else if (isObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      const child = join(path, key);
      if (key === "token") found.push(child);
      findTokenKeys(entry, child, found);
    }
  }
  return found;
}

function checkPermissions(c, value, path) {
  return checkArray(c, value, path, { max: AGENT_PERMISSIONS.length, unique: true, each: (entry, ep) => checkEnum(c, entry, ep, AGENT_PERMISSIONS) });
}

export function validateAgents(agents) {
  const c = new Collector();
  if (!isObject(agents)) {
    c.fail("", "type", "agents must be an object");
    c.throwIfFailed("Agents");
  }
  for (const path of findTokenKeys(agents, "", [])) c.fail(path, "forbidden", "plain-text tokens must not be stored; use tokenHash");
  field(c, agents, "actors", "", { check: (v, p) => checkArray(c, v, p, { max: 100, uniqueBy: (e) => e?.id, each: (actor, ap) => {
    if (!isObject(actor)) return c.fail(ap, "type", "must be an object");
    field(c, actor, "id", ap, { required: true, check: (s, sp) => checkString(c, s, sp, { min: 1, max: 80, pattern: AGENT_ID_PATTERN }) });
    field(c, actor, "kind", ap, { required: true, check: (s, sp) => {
      if (!checkEnum(c, s, sp, ["human", "agent"])) return false;
      if (typeof actor.id === "string" && AGENT_ID_PATTERN.test(actor.id) && !actor.id.startsWith(`${s}:`)) {
        return c.fail(sp, "consistency", "must match the id prefix");
      }
      return true;
    } });
    field(c, actor, "tokenHash", ap, { check: (s, sp) => checkString(c, s, sp, { min: 1, max: 71, pattern: HASH_PATTERN }) });
    field(c, actor, "tokenExpiresAt", ap, { check: (s, sp) => checkTimestamp(c, s, sp) });
    field(c, actor, "createdAt", ap, { required: true, check: (s, sp) => checkTimestamp(c, s, sp) });
    field(c, actor, "permissions", ap, { check: (s, sp) => {
      if (actor.kind === "human") return c.fail(sp, "forbidden", "humans have every human action; permissions apply to agents only");
      return checkPermissions(c, s, sp);
    } });
    checkUnknown(c, actor, new Set(["id", "kind", "tokenHash", "tokenExpiresAt", "createdAt", "permissions", "token"]), ap);
    return true;
  } }) });
  if (Array.isArray(agents.actors)) {
    const seen = new Map();
    agents.actors.forEach((actor, index) => {
      if (!isObject(actor) || typeof actor.tokenHash !== "string") return;
      if (seen.has(actor.tokenHash)) c.fail(`actors[${index}].tokenHash`, "unique", "must be unique across actors");
      seen.set(actor.tokenHash, index);
    });
  }
  field(c, agents, "defaultAgentPermissions", "", { check: (v, p) => checkPermissions(c, v, p) });
  checkUnknown(c, agents, new Set(["actors", "defaultAgentPermissions", "token"]));
  c.throwIfFailed("Agents");
  return agents;
}
