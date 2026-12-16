// Code facts to candidate drafts (specs/013-brownfield-candidates, data-model.md §4 to §6).
// Pure: no file or network access. The service captures evidence, assigns IDs and writes.
import { redactSecrets } from "./redaction.js";
import { CODE_REF_PATTERN } from "./spec-schema.js";

export const REVERSE_KINDS = Object.freeze(["route", "function", "test", "guard"]);

export const REVERSE_CONFIDENCE = Object.freeze({
  route: Object.freeze({ javascript: 0.5, typescript: 0.5 }),
  function: Object.freeze({ javascript: 0.4, typescript: 0.4, python: 0.3 }),
  test: Object.freeze({ javascript: 0.5, typescript: 0.5, python: 0.4 }),
  guard: Object.freeze({ javascript: 0.3, typescript: 0.3 })
});

const API_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const API_PATH = /^\/\S*$/;
const TITLE_LIMIT = 200;
const SCENARIO_LIMIT = 1000;
const CONDITION_LIMIT = 1000;
const MESSAGE_LIMIT = 200;
const STATEMENT_LIMIT = 4000;
const RULE_LINK_TYPES = new Set(["governed-by", "constrained-by"]);
const COMPARABLE_EVIDENCE = new Set(["code", "test"]);
const SCENARIO_LINE = /^\s*(?:\/\/|#)\s*(given|when|then)\b[\s:,-]*(.+)$/i;
const SCENARIO_FALLBACK = Object.freeze({ given: "Not stated in the test", then: "The test assertions pass" });
const TAGS = Object.freeze(["reverse"]);

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortedIds = (ids) => [...new Set(ids)].sort(compareText);
const isRejected = (record) => record.status === "rejected";
const isReverse = (record) => record.source === "reverse-engineered";
const confidenceFor = (kind, language) => REVERSE_CONFIDENCE[kind][language] ?? REVERSE_CONFIDENCE[kind].javascript;

// "/members/:id/close/" -> "/members/{id}/close"
export function normalizeRoutePath(path) {
  const segments = String(path).split("/").map((segment) => segment.replace(/^:([A-Za-z0-9_]+)$/, "{$1}"));
  const joined = segments.join("/");
  return joined.length > 1 && joined.endsWith("/") ? joined.replace(/\/+$/, "") || "/" : joined;
}

// "closeMembership" -> "Close membership"; "get_user_by_id" -> "Get user by id"
export function humanize(name) {
  const words = String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
  if (words.length === 0) return String(name).slice(0, TITLE_LIMIT);
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return words.join(" ").slice(0, TITLE_LIMIT);
}

export function testLevel(path) {
  const segments = String(path).split("/");
  const base = segments.at(-1);
  if (segments.includes("e2e") || base.includes(".e2e.")) return "e2e";
  if (segments.includes("integration") || base.includes(".int.") || base.includes(".integration.")) return "integration";
  return "unit";
}

// `lines` are the test's own lines. Missing parts get a fallback that marks the scenario as not stated.
export function scenarioFromComments(lines, title) {
  const found = {};
  for (const line of lines ?? []) {
    const match = String(line).match(SCENARIO_LINE);
    if (!match) continue;
    const word = match[1].toLowerCase();
    const text = match[2].trim();
    if (found[word] === undefined && text) found[word] = redactSecrets(text).slice(0, SCENARIO_LIMIT);
  }
  return {
    id: "SC-1",
    given: found.given ?? SCENARIO_FALLBACK.given,
    when: found.when ?? String(title).slice(0, SCENARIO_LIMIT),
    then: found.then ?? SCENARIO_FALLBACK.then
  };
}

// Text copied from a guard: redacted first, so no title, key or output can hold a secret.
export function guardText(text) {
  return redactSecrets(String(text)).replace(/\s+/g, " ").trim();
}

// A test whose line range holds another test in the same file (a describe block) is not a candidate.
function containsAnother(test, tests) {
  return tests.some((other) => other !== test && other.file === test.file &&
    other.line >= test.line && other.endLine <= test.endLine &&
    (other.line > test.line || other.endLine < test.endLine));
}

function splitStore(records) {
  const items = [];
  const links = [];
  for (const record of records ?? []) {
    if (typeof record?.id === "string" && record.id.startsWith("LINK-")) links.push(record);
    else items.push(record);
  }
  return { items, links };
}

// Data model §6.1. A rejection holds while some code or test evidence still hashes to the fact's lines,
// or when there is no such evidence to compare.
function stillBlocks(item, fact, byId) {
  const comparable = (item.evidence ?? []).map((id) => byId.get(id))
    .filter((entry) => entry?.type === "evidence" && COMPARABLE_EVIDENCE.has(entry.kind) && entry.locator?.path);
  return comparable.length === 0 ||
    comparable.some((entry) => entry.locator.path === fact.file && entry.contentHash === fact.contentHash);
}

// Splits the rejected items that match a fact: the blocking ones make the skip, all of them are what a new draft replaces.
function rejection(matching, fact, byId) {
  const blocking = matching.filter((item) => stillBlocks(item, fact, byId));
  return {
    blocked: blocking.length ? { reason: "rejected-before", by: blocking.map((item) => item.id) } : null,
    replaces: sortedIds(matching.map((item) => item.id))
  };
}

const codeRefsOf = (file, name, kind) => {
  const refs = new Set([`code:${file}#${name}`]);
  if (kind === "method" && name.includes(".")) refs.add(`code:${file}#${name.split(".")[0]}`);
  return refs;
};

function routeSkip(route, method, path, items, byId) {
  const apis = items.filter((item) => item.type === "api" && item.method === method &&
    typeof item.path === "string" && normalizeRoutePath(item.path) === path);
  const { blocked, replaces } = rejection(apis.filter((item) => isRejected(item) && isReverse(item)), route, byId);
  if (blocked) return { skip: blocked };
  const proposed = apis.filter((item) => !isRejected(item) && isReverse(item));
  if (proposed.length) return { skip: { reason: "exists", by: proposed.map((item) => item.id) } };
  const covered = apis.filter((item) => !isRejected(item));
  if (covered.length) return { skip: { reason: "covered", by: covered.map((item) => item.id) } };
  return { replaces };
}

function functionSkip(symbol, items, links, byId) {
  const ref = `code:${symbol.file}#${symbol.name}`;
  const linksTo = links.filter((link) => link.to === ref);
  const requirementsFrom = (candidates) => candidates
    .map((link) => byId.get(link.from))
    .filter((item) => item?.type === "requirement" && isReverse(item));
  const { blocked, replaces } = rejection(requirementsFrom(linksTo).filter(isRejected), symbol, byId);
  if (blocked) return { skip: blocked };
  const proposed = requirementsFrom(linksTo.filter((link) => !isRejected(link))).filter((item) => !isRejected(item));
  if (proposed.length) return { skip: { reason: "exists", by: proposed.map((item) => item.id) } };
  // Rejected candidates and reverse-engineered rule candidates say nothing about what a function should do.
  const ignored = (item) => Boolean(item) && isReverse(item) && (isRejected(item) || item.type === "rule");
  const refs = codeRefsOf(symbol.file, symbol.name, symbol.kind);
  const coveringLinks = links.filter((link) => !isRejected(link) && (refs.has(link.from) || refs.has(link.to)) &&
    !ignored(byId.get(link.from)) && !ignored(byId.get(link.to)));
  if (coveringLinks.length) return { skip: { reason: "covered", by: coveringLinks.map((link) => link.id) } };
  const evidenceIds = new Set(items.filter((item) => item.type === "evidence" && !isRejected(item) &&
    item.locator?.path === symbol.file && item.locator?.symbol === symbol.name).map((item) => item.id));
  if (evidenceIds.size) {
    const citing = items.filter((item) => !isRejected(item) && !ignored(item) &&
      (item.evidence ?? []).some((id) => evidenceIds.has(id)));
    if (citing.length) return { skip: { reason: "covered", by: citing.map((item) => item.id) } };
  }
  if (!CODE_REF_PATTERN.test(ref)) return { skip: { reason: "unsupported-name", by: [] } };
  return { replaces };
}

function testSkip(test, title, items, byId) {
  const ref = `code:${test.file}`;
  const specs = items.filter((item) => item.type === "test-spec" && item.title === title &&
    (item.codeRefs ?? []).includes(ref));
  const { blocked, replaces } = rejection(specs.filter((item) => isRejected(item) && isReverse(item)), test, byId);
  if (blocked) return { skip: blocked };
  const proposed = specs.filter((item) => !isRejected(item) && isReverse(item));
  if (proposed.length) return { skip: { reason: "exists", by: proposed.map((item) => item.id) } };
  const covered = specs.filter((item) => !isRejected(item));
  if (covered.length) return { skip: { reason: "covered", by: covered.map((item) => item.id) } };
  if (!title.trim() || !CODE_REF_PATTERN.test(ref)) return { skip: { reason: "unsupported-name", by: [] } };
  return { replaces };
}

function guardSkip(fact, condition, items, links, byId) {
  const ref = `code:${fact.file}#${fact.symbol}`;
  const linksTo = links.filter((link) => link.to === ref);
  const reverseRulesFrom = (candidates) => candidates
    .map((link) => byId.get(link.from))
    .filter((item) => item?.type === "rule" && isReverse(item) && item.condition === condition);
  const { blocked, replaces } = rejection(reverseRulesFrom(linksTo).filter(isRejected), fact, byId);
  if (blocked) return { skip: blocked };
  const proposed = reverseRulesFrom(linksTo.filter((link) => !isRejected(link))).filter((item) => !isRejected(item));
  if (proposed.length) return { skip: { reason: "exists", by: proposed.map((item) => item.id) } };

  // Covered: a rule someone wrote, linked to the function or governing a requirement implemented in it.
  const refs = codeRefsOf(fact.file, fact.symbol, fact.symbol.includes(".") ? "method" : "function");
  const active = links.filter((link) => !isRejected(link));
  const isWrittenRule = (item) => item?.type === "rule" && !isRejected(item) && !isReverse(item);
  const linked = active.flatMap((link) => [
    ...(refs.has(link.from) ? [byId.get(link.to)] : []),
    ...(refs.has(link.to) ? [byId.get(link.from)] : [])
  ]);
  const implementing = new Set(active
    .filter((link) => link.type === "implemented-in" && refs.has(link.to))
    .map((link) => byId.get(link.from))
    .filter((item) => item?.type === "requirement" && !isRejected(item))
    .map((item) => item.id));
  const governing = active
    .filter((link) => RULE_LINK_TYPES.has(link.type) && implementing.has(link.from))
    .map((link) => byId.get(link.to));
  const covering = [...linked, ...governing].filter(isWrittenRule);
  if (covering.length) return { skip: { reason: "covered", by: covering.map((item) => item.id) } };
  if (!condition || !CODE_REF_PATTERN.test(ref)) return { skip: { reason: "unsupported-name", by: [] } };
  return { replaces };
}

function routeDraft(route, method, path, key) {
  const title = `${method} ${path}`;
  const statement = route.handler
    ? `The system exposes ${title}, handled by ${route.handler} in ${route.file}.`
    : `The system exposes ${title}, defined in ${route.file}.`;
  const confidence = confidenceFor("route", route.language);
  return {
    kind: "route",
    key,
    item: { type: "api", method, path, title, statement, confidence, tags: [...TAGS] },
    evidence: { kind: "code", path: route.file, startLine: route.line, endLine: route.endLine, symbol: `${method} ${route.path}` },
    link: { to: `code:${route.file}`, type: "defined-in", confidence },
    source: { file: route.file, line: route.line }
  };
}

function functionDraft(symbol, key) {
  const shortName = symbol.kind === "method" ? symbol.name.split(".").at(-1) : symbol.name;
  const confidence = confidenceFor("function", symbol.language);
  return {
    kind: "function",
    key,
    item: {
      type: "requirement", kind: "functional", priority: "medium", title: humanize(shortName),
      statement: `Candidate from code: ${symbol.name} in ${symbol.file}. Confirm what it should do before approval.`,
      confidence, tags: [...TAGS]
    },
    evidence: { kind: "code", path: symbol.file, startLine: symbol.line, endLine: symbol.endLine, symbol: symbol.name },
    link: { to: `code:${symbol.file}#${symbol.name}`, type: "implemented-in", confidence },
    source: { file: symbol.file, line: symbol.line }
  };
}

function testDraft(test, title, key, readLines) {
  const lines = (readLines?.(test.file) ?? []).slice(test.line - 1, test.endLine);
  return {
    kind: "test",
    key,
    item: {
      type: "test-spec", level: testLevel(test.file), title,
      statement: `Candidate from test: "${title}" in ${test.file}.`,
      scenarios: [scenarioFromComments(lines, title)],
      codeRefs: [`code:${test.file}`],
      confidence: confidenceFor("test", test.language), tags: [...TAGS]
    },
    evidence: { kind: "test", path: test.file, startLine: test.line, endLine: test.endLine, symbol: test.name },
    link: null,
    source: { file: test.file, line: test.line }
  };
}

function guardDraft(fact, condition, key) {
  const symbol = fact.symbol;
  const message = fact.message === null || fact.message === undefined ? null
    : guardText(fact.message).slice(0, MESSAGE_LIMIT) || null;
  const errorName = fact.errorName ? guardText(fact.errorName) : null;
  const thrown = `${symbol} throws ${errorName ?? "an error"}`;
  const confidence = confidenceFor("guard", fact.language);
  return {
    kind: "guard",
    key,
    item: {
      type: "rule", ruleKind: "validation",
      title: message ?? `Guard in ${humanize(symbol.split(".").at(-1))}`.slice(0, TITLE_LIMIT),
      statement: (`Candidate from code: ${symbol} in ${fact.file} rejects the call when ${condition}. ` +
        "State the business rule this guard enforces before approval.").slice(0, STATEMENT_LIMIT),
      condition,
      consequence: message ? `${thrown}: ${message}` : thrown,
      exceptions: [],
      confidence, tags: [...TAGS]
    },
    evidence: { kind: "code", path: fact.file, startLine: fact.line, endLine: fact.endLine, symbol },
    link: { to: `code:${fact.file}#${symbol}`, type: "implemented-in", confidence },
    source: { file: fact.file, line: fact.line }
  };
}

// facts: CodeFacts; items: every stored item and link; readLines(path) -> string[] (index 0 is line 1).
// Returns { drafts: [{ kind, key, item, evidence, link, source, rejectedBefore }], skipped: [{ kind, key, reason, by }] }.
export function planCandidates({ facts, kinds = REVERSE_KINDS, items: records = [], readLines } = {}) {
  const { items, links } = splitStore(records);
  const wanted = new Set(kinds);
  const byId = new Map(items.map((item) => [item.id, item]));
  const drafts = [];
  const skipped = [];
  const skip = (kind, key, { reason, by }) => skipped.push({ kind, key, reason, by: sortedIds(by) });
  const add = (draft, replaces) => drafts.push({ ...draft, rejectedBefore: replaces });

  if (wanted.has("route")) {
    const seen = new Set();
    for (const route of facts?.routes ?? []) {
      if (route.isTest) continue;
      const method = String(route.method).toUpperCase();
      const path = normalizeRoutePath(route.path);
      const key = `api|${route.file}#${method} ${route.path}`;
      const identity = `${method} ${path}`;
      if (seen.has(identity)) {
        skip("route", key, { reason: "duplicate-in-run", by: [] });
        continue;
      }
      seen.add(identity);
      const found = routeSkip(route, method, path, items, byId);
      const supported = API_METHODS.has(method) && API_PATH.test(path) && path.length <= 500 &&
        CODE_REF_PATTERN.test(`code:${route.file}`);
      if (found.skip) skip("route", key, found.skip);
      else if (!supported) skip("route", key, { reason: "unsupported-name", by: [] });
      else add(routeDraft(route, method, path, key), found.replaces);
    }
  }

  if (wanted.has("function")) {
    const seen = new Set();
    for (const symbol of facts?.symbols ?? []) {
      if (!symbol.exported || symbol.isTest || !["function", "method"].includes(symbol.kind)) continue;
      const key = `requirement|${symbol.file}#${symbol.name}`;
      if (seen.has(key)) {
        skip("function", key, { reason: "duplicate-in-run", by: [] });
        continue;
      }
      seen.add(key);
      const found = functionSkip(symbol, items, links, byId);
      if (found.skip) skip("function", key, found.skip);
      else add(functionDraft(symbol, key), found.replaces);
    }
  }

  if (wanted.has("test")) {
    const tests = facts?.tests ?? [];
    const seen = new Set();
    for (const test of tests) {
      const key = `test-spec|${test.file}#${test.name}`;
      if (containsAnother(test, tests)) {
        skip("test", key, { reason: "container", by: [] });
        continue;
      }
      if (seen.has(key)) {
        skip("test", key, { reason: "duplicate-in-run", by: [] });
        continue;
      }
      seen.add(key);
      const title = String(test.name).slice(0, TITLE_LIMIT);
      const found = testSkip(test, title, items, byId);
      if (found.skip) skip("test", key, found.skip);
      else add(testDraft(test, title, key, readLines), found.replaces);
    }
  }

  if (wanted.has("guard")) {
    const seen = new Set();
    for (const fact of facts?.guards ?? []) {
      if (!fact.exported || fact.isTest) continue;
      const condition = guardText(fact.condition).slice(0, CONDITION_LIMIT);
      const key = `rule|${fact.file}#${fact.symbol} if ${condition}`;
      if (seen.has(key)) {
        skip("guard", key, { reason: "duplicate-in-run", by: [] });
        continue;
      }
      seen.add(key);
      const found = guardSkip(fact, condition, items, links, byId);
      if (found.skip) skip("guard", key, found.skip);
      else add(guardDraft(fact, condition, key), found.replaces);
    }
  }

  return { drafts, skipped };
}
