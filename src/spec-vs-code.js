// Spec-vs-code comparison (specs/014-spec-vs-code, data-model.md). Classifies each approved requirement as
// covered, partial, missing, contradiction, stale or unverifiable, and lists exported code no spec item mentions.
// Every rule is a deterministic text or graph check: no LLM, no network. Results are evidence for a human, not
// approved knowledge.
import { isTestFile } from "./code-graph.js";
import { lineRangeHash } from "./evidence-provider.js";
import { redactSecrets } from "./redaction.js";
import { CODE_PREFIX, buildSpecGraph } from "./spec-graph.js";

export const CLAUSE_MATCH_THRESHOLD = 0.6;
export const SEVERITY_ORDER = Object.freeze(["none", "low", "medium", "high", "critical"]);
export const CLASSES = Object.freeze(["covered", "partial", "missing", "contradiction", "stale", "unverifiable"]);
export const REPORT_SCHEMA_VERSION = 1;

const STOPWORDS = new Set(("a an the is are be been must should shall may can will to of in on for with by at from and or " +
  "not no if when then that this it its as").split(" "));
const SUFFIXES = ["ing", "ed", "es", "al", "s", "e"];
const SYNONYMS = Object.freeze({ zero: "0", one: "1", none: "0" });
const MIN_STEM = 4;
const CANDIDATE_LIMIT = 3;
const H2_CONFIDENCE = 0.6;
const H2_REACH = 3;
const BASE_CONFIDENCE = 0.8;
const PYTHON_CONFIDENCE_CAP = 0.6;
const EXCERPT_LIMIT = 200;

const IMPLEMENTATION_FROM_ITEM = new Set(["implemented-by", "implemented-in"]);
const RULE_LINK_TYPES = new Set(["governed-by", "constrained-by"]);
const UNDOCUMENTED_KINDS = new Set(["function", "class", "method"]);

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isCodeRef = (value) => typeof value === "string" && value.startsWith(CODE_PREFIX);
const codeIdOf = (ref) => ref.slice(CODE_PREFIX.length);
const rank = (severity) => SEVERITY_ORDER.indexOf(severity);
const lowerOneStep = (severity) => SEVERITY_ORDER[Math.max(0, rank(severity) - 1)];
const round2 = (value) => Math.round(value * 100) / 100;

// ---------- terms and clauses ----------

function stem(word) {
  for (const suffix of SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= MIN_STEM) return word.slice(0, -suffix.length);
  }
  return word;
}

// Terms of a text: split camelCase and snake_case, lowercase, split on non-alphanumerics, drop stopwords, strip one
// suffix, map number words. With `code: true` stopwords are kept: code text is only searched, never matched as a clause.
export function extractTerms(text, { code = false } = {}) {
  const spaced = String(text ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  const terms = new Set();
  for (const word of spaced.split(/[^a-z0-9]+/)) {
    if (!word || (!code && STOPWORDS.has(word))) continue;
    const stemmed = stem(word);
    terms.add(SYNONYMS[stemmed] ?? stemmed);
  }
  return [...terms].sort(compareText);
}

// Splits on ";", ", and" and " and ". Empty clauses are dropped.
export function splitClauses(text) {
  return String(text ?? "").split(/\s*;\s*|,\s+and\s+|\s+and\s+/i).map((clause) => clause.trim()).filter(Boolean);
}

// Clauses from acceptance criteria (given and then; `when` names the action) and from the rules passed in, which the
// caller has limited to approved rules linked by approved governed-by or constrained-by links. A rule gives its
// `condition`, else its `statement`. Sorted by source then text; a repeated term set is kept once.
export function requirementClauses(requirement, rulesById = new Map()) {
  const rules = rulesById instanceof Map ? [...rulesById.values()] : Object.values(rulesById ?? {});
  const raw = [];
  for (const [index, criterion] of (requirement.acceptanceCriteria ?? []).entries()) {
    const source = criterion.id ?? `AC-${index + 1}`;
    for (const part of [criterion.given, criterion.then]) {
      for (const text of splitClauses(part)) raw.push({ text, source });
    }
  }
  for (const rule of rules) {
    for (const text of splitClauses(rule.condition ?? rule.statement)) raw.push({ text, source: rule.id });
  }
  raw.sort((a, b) => compareText(a.source, b.source) || compareText(a.text, b.text));
  const seen = new Set();
  const clauses = [];
  for (const entry of raw) {
    const terms = extractTerms(entry.text);
    const key = terms.join(" ");
    if (terms.length === 0 || seen.has(key)) continue;
    seen.add(key);
    clauses.push({ text: entry.text, source: entry.source, terms });
  }
  return clauses;
}

// A clause matches when at least `threshold` of its terms are in the code; a one-term clause needs that term.
export function matchClause(clause, codeTerms, threshold = CLAUSE_MATCH_THRESHOLD) {
  const found = codeTerms instanceof Set ? codeTerms : new Set(codeTerms);
  const hits = clause.terms.filter((term) => found.has(term)).length;
  const ratio = clause.terms.length === 0 ? 0 : hits / clause.terms.length;
  const matched = clause.terms.length === 1 ? hits === 1 : ratio >= threshold;
  return { matched, ratio: round2(ratio) };
}

// ---------- H2 inverted guard ----------

const RULE_EQUALITY = /^(.*?)\s*(?:\bis\b|\bequals\b|===?|=)\s*(.+?)\s*$/i;

function literalValue(text) {
  const value = text.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return { kind: "number", value: Number(value) };
  const word = SYNONYMS[value.toLowerCase()];
  if (word !== undefined) return { kind: "number", value: Number(word) };
  const quoted = value.match(/^(["'])(.*)\1$/);
  if (quoted) return { kind: "string", value: quoted[2] };
  return null;
}

const sameLiteral = (a, b) => a.kind === b.kind && a.value === b.value;

// The text inside `if ( ... )` starting at `open`, or null when the parentheses do not close on this text.
function conditionAt(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) return { condition: text.slice(open + 1, index), end: index + 1 };
    }
  }
  return null;
}

const REJECTS = /\bthrow\b|\breturn\s+false\b|\breturn\s+null\b|\breturn\s*;/;

// Rule clauses of the form `<term> is|equals|=|== <number or quoted string>`; a guard `if (<expr> === <value>)` (or `==`)
// whose expression ends with that term and whose block rejects within H2_REACH lines rejects the state the rule
// requires. `!==`, `!=`, `>` and `<` guards are consistent with the rule and never match. A text pattern, not a proof.
export function findInvertedGuards(ruleClauses, symbolSource, { startLine = 1 } = {}) {
  const wanted = [];
  for (const clause of ruleClauses) {
    const parts = String(clause.text).match(RULE_EQUALITY);
    if (!parts) continue;
    const value = literalValue(parts[2]);
    const term = extractTerms(parts[1]).at(-1);
    if (value && term) wanted.push({ term, value, raw: parts[2].trim() });
  }
  if (wanted.length === 0) return [];
  const lines = String(symbolSource ?? "").replace(/\r\n/g, "\n").split("\n");
  const found = [];
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(/\bif\s*\(/g)) {
      const open = match.index + match[0].length - 1;
      const parsed = conditionAt(line, open);
      if (!parsed) continue;
      const equality = parsed.condition.match(/^(.*?[^!=<>\s])\s*(===|==)\s*([^=].*)$/);
      if (!equality) continue;
      const identifier = equality[1].match(/([A-Za-z_$][\w$]*)\s*$/);
      const guardValue = literalValue(equality[3]);
      if (!identifier || !guardValue) continue;
      const guardTerm = extractTerms(identifier[1]).at(-1);
      const reach = [line.slice(parsed.end), ...lines.slice(index + 1, index + 1 + H2_REACH)].join("\n");
      if (!REJECTS.test(reach)) continue;
      for (const rule of wanted) {
        if (rule.term !== guardTerm || !sameLiteral(rule.value, guardValue)) continue;
        found.push({ line: startLine + index, excerpt: redactSecrets(line.trim()).slice(0, EXCERPT_LIMIT), term: rule.term, value: rule.raw });
      }
    }
  }
  return found;
}

// ---------- comparison context ----------

function linesOf(readText, path, startLine, endLine) {
  const text = readText(path);
  if (text === null || text === undefined) return null;
  return String(text).replace(/\r\n/g, "\n").split("\n").slice(startLine - 1, endLine).join("\n");
}

// Builds what classifyRequirement and findUndocumented read. Exported for tests.
export function createComparisonContext({ items, links, scan, codeGraph, symbols, routes, readText, settings = {} }) {
  const liveLinks = links.filter((link) => link.status !== "rejected").sort((a, b) => compareText(a.id, b.id));
  const { graph, diagnostics } = buildSpecGraph({ items, links: liveLinks, codeGraph, includeLinkStatuses: ["approved", "proposed"] });
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const codeNodes = new Map((codeGraph?.nodes ?? []).map((node) => [node.id, node]));
  const files = new Map((scan?.files ?? []).map((file) => [file.path, file]));
  const linksByEnd = new Map();
  for (const link of liveLinks) {
    for (const end of new Set([link.from, link.to])) {
      if (!linksByEnd.has(end)) linksByEnd.set(end, []);
      linksByEnd.get(end).push(link);
    }
  }
  const factSymbols = symbols ?? (codeGraph?.nodes ?? []).filter((node) => node.type === "symbol")
    .map((node) => ({ ...node, isTest: isTestFile(node.file ?? ""), language: files.get(node.file)?.language }));
  const factRoutes = routes ?? (codeGraph?.nodes ?? []).filter((node) => node.type === "api")
    .map((node) => ({ ...node, isTest: isTestFile(node.file ?? "") }));
  return {
    graph,
    diagnostics,
    itemsById,
    links: liveLinks,
    linksByEnd,
    codeNodes,
    files,
    symbols: factSymbols,
    routes: factRoutes,
    readText: readText ?? ((path) => files.get(path)?.content ?? null),
    truncated: scan?.truncated === true,
    threshold: settings.clauseMatchThreshold ?? CLAUSE_MATCH_THRESHOLD
  };
}

const isApprovedItem = (ctx, id, types) => {
  const item = ctx.itemsById.get(id);
  return Boolean(item) && item.status === "approved" && (!types || types.includes(item.type));
};

// Implementation links of a requirement with the given status: item -> code (implemented-by, implemented-in) or
// code -> item (implements).
// The code end of an implementation link of the requirement, or null for any other link.
export function implementationEnd(link, requirementId) {
  if (link.from === requirementId && IMPLEMENTATION_FROM_ITEM.has(link.type) && isCodeRef(link.to)) return link.to;
  if (link.to === requirementId && link.type === "implements" && isCodeRef(link.from)) return link.from;
  return null;
}

function implementationLinks(ctx, requirementId, status) {
  return (ctx.linksByEnd.get(requirementId) ?? []).filter((link) => link.status === status && implementationEnd(link, requirementId) !== null)
    .map((link) => ({ link: link.id, code: implementationEnd(link, requirementId), record: link }));
}

// A test link counts only when its code end is a test node or sits in a test file.
function isTestEndpoint(ctx, ref) {
  const node = ctx.codeNodes.get(codeIdOf(ref));
  if (!node) return false;
  if (node.type === "test") return true;
  if (node.type === "file") return node.isTestFile === true || isTestFile(node.id);
  return isTestFile(node.file ?? "");
}

function testLinks(ctx, requirementId) {
  return (ctx.linksByEnd.get(requirementId) ?? []).filter((link) => link.status === "approved" && (
    (link.from === requirementId && link.type === "verified-by" && isCodeRef(link.to) && isTestEndpoint(ctx, link.to)) ||
    (link.to === requirementId && link.type === "tests" && isCodeRef(link.from) && isTestEndpoint(ctx, link.from))
  )).map((link) => ({ link: link.id, code: link.from === requirementId ? link.to : link.from, record: link }));
}

function linkedRules(ctx, requirementId) {
  const rules = new Map();
  for (const link of ctx.linksByEnd.get(requirementId) ?? []) {
    if (link.status !== "approved" || !RULE_LINK_TYPES.has(link.type)) continue;
    const other = link.from === requirementId ? link.to : link.from;
    if (isApprovedItem(ctx, other, ["rule"])) rules.set(other, ctx.itemsById.get(other));
  }
  return new Map([...rules.entries()].sort((a, b) => compareText(a[0], b[0])));
}

// Source text of a code endpoint: a symbol's lines, or the whole file for a file endpoint.
function endpointSource(ctx, ref) {
  const node = ctx.codeNodes.get(codeIdOf(ref));
  if (!node) return null;
  if (node.type === "file") {
    const text = ctx.readText(node.id);
    return text === null || text === undefined ? null : { path: node.id, text: String(text), startLine: 1 };
  }
  if (!node.file || !Number.isInteger(node.line)) return null;
  const text = linesOf(ctx.readText, node.file, node.line, node.endLine ?? node.line);
  return text === null ? null : { path: node.file, text, startLine: node.line };
}

function contradictionsOf(ctx, requirement, implementation, rules) {
  const own = [];
  const listed = [];
  for (const link of ctx.linksByEnd.get(requirement.id) ?? []) {
    if (link.type !== "contradicts" || !["approved", "proposed"].includes(link.status)) continue;
    const reason = `${link.from} contradicts ${link.to} (${link.status} link)`;
    if (link.from === requirement.id) {
      if (isCodeRef(link.to) || isApprovedItem(ctx, link.to, ["requirement", "rule"])) {
        own.push({ heuristic: "H1", with: link.to, link: link.id, confidence: link.confidence, reason });
      }
    } else if (isApprovedItem(ctx, link.from, ["requirement", "rule"])) {
      listed.push({ heuristic: "H1", with: link.from, link: link.id, confidence: link.confidence, reason });
    }
  }
  const ruleClauses = requirementClauses({}, rules);
  for (const entry of implementation) {
    const source = endpointSource(ctx, entry.code);
    if (!source) continue;
    for (const guard of findInvertedGuards(ruleClauses, source.text, { startLine: source.startLine })) {
      own.push({
        heuristic: "H2", with: entry.code, path: source.path, line: guard.line, excerpt: guard.excerpt, confidence: H2_CONFIDENCE,
        reason: `${source.path}:${guard.line} rejects ${guard.term} = ${guard.value}, which a linked rule requires (source pattern, not a proof)`
      });
    }
  }
  return { own, listed };
}

function staleOf(ctx, links) {
  const stale = [];
  const seen = new Set();
  for (const entry of links) {
    if (!ctx.codeNodes.has(codeIdOf(entry.code)) && !seen.has(`${entry.link}|${entry.code}`)) {
      seen.add(`${entry.link}|${entry.code}`);
      stale.push({ link: entry.link, code: entry.code, reason: "endpoint-missing" });
    }
    for (const id of entry.record.evidence ?? []) {
      const evidence = ctx.itemsById.get(id);
      if (seen.has(id) || !evidence || evidence.status === "rejected" || !["code", "test"].includes(evidence.kind)) continue;
      const { path, startLine, endLine } = evidence.locator ?? {};
      if (!path || !evidence.contentHash) continue;
      seen.add(id);
      const text = ctx.readText(path);
      if (text === null || text === undefined) {
        stale.push({ evidence: id, path, expected: evidence.contentHash, actual: null });
        continue;
      }
      const actual = lineRangeHash(text, startLine ?? 1, endLine);
      if (actual !== evidence.contentHash) stale.push({ evidence: id, path, expected: evidence.contentHash, actual });
    }
  }
  return stale.sort((a, b) => compareText(a.evidence ?? a.code, b.evidence ?? b.code));
}

function exportedSymbols(ctx) {
  return candidateSymbols(ctx.symbols);
}

// Symbols that may be suggested as an implementation: exported, not in a test, a function, class or method.
export function candidateSymbols(symbols) {
  return symbols.filter((symbol) => symbol.exported === true && !symbol.isTest && UNDOCUMENTED_KINDS.has(symbol.kind));
}

// One rule for sync's candidates (data model, candidates) and context's suggested code (spec 024 FR-002).
// proposed: [{ link, code }] proposed implementation links, kept first and in the given order.
// → [{ code, source: "proposed-link", link, score: 1 } | { code, source: "title-match", score }]
export function suggestImplementation({ title, proposed = [], symbols = [] }) {
  const titleTerms = extractTerms(title ?? "");
  const scored = [];
  if (titleTerms.length > 0) {
    for (const symbol of candidateSymbols(symbols)) {
      const terms = new Set(extractTerms(symbol.name));
      const score = titleTerms.filter((term) => terms.has(term)).length / titleTerms.length;
      if (score >= CLAUSE_MATCH_THRESHOLD) scored.push({ code: `${CODE_PREFIX}${symbol.id}`, source: "title-match", score: round2(score) });
    }
  }
  scored.sort((a, b) => b.score - a.score || compareText(a.code, b.code));
  const linked = new Set(proposed.map((entry) => entry.code));
  return [
    ...proposed.map(({ link, code }) => ({ code, source: "proposed-link", link, score: 1 })),
    ...scored.filter((entry) => !linked.has(entry.code)).slice(0, CANDIDATE_LIMIT)
  ];
}

function candidatesOf(ctx, requirement) {
  const proposed = implementationLinks(ctx, requirement.id, "proposed").map(({ link, code }) => ({ link, code }));
  return suggestImplementation({ title: requirement.title, proposed, symbols: ctx.symbols })
    .map((entry) => (entry.source === "proposed-link" ? { link: entry.link, code: entry.code } : { code: entry.code, score: entry.score }));
}

function restsOnPython(ctx, implementation) {
  if (implementation.length === 0) return false;
  return implementation.every((entry) => {
    const node = ctx.codeNodes.get(codeIdOf(entry.code));
    const path = node?.type === "file" ? node.id : node?.file;
    return ctx.files.get(path)?.language === "python";
  });
}

// One result per approved requirement, in the data-model decision order; stops at the first class that applies.
export function classifyRequirement(ctx, requirement) {
  const implementation = implementationLinks(ctx, requirement.id, "approved");
  const tests = testLinks(ctx, requirement.id);
  const rules = linkedRules(ctx, requirement.id);
  const clauses = requirementClauses(requirement, rules);
  const codeTerms = new Set();
  for (const entry of implementation) {
    const source = endpointSource(ctx, entry.code);
    if (source) for (const term of extractTerms(source.text, { code: true })) codeTerms.add(term);
  }
  const matchedClauses = clauses.map((clause) => ({
    text: redactSecrets(clause.text), source: clause.source, terms: clause.terms, ...matchClause(clause, codeTerms, ctx.threshold)
  }));
  const { own, listed } = contradictionsOf(ctx, requirement, implementation, rules);
  const stale = staleOf(ctx, [...implementation, ...tests]);
  const candidates = implementation.length === 0 ? candidatesOf(ctx, requirement) : [];

  let klass;
  let severity;
  let reasons = [];
  if (own.length > 0) {
    klass = "contradiction";
    severity = "high";
  } else if (stale.length > 0) {
    klass = "stale";
    severity = "medium";
    reasons = [...new Set(stale.map((entry) => (entry.reason === "endpoint-missing" ? "endpoint-missing" : "evidence-changed")))].sort();
  } else if (implementation.length === 0 && clauses.length === 0 && candidates.length === 0) {
    klass = "unverifiable";
    severity = "low";
  } else if (implementation.length === 0) {
    klass = "missing";
    severity = "high";
  } else if (matchedClauses.every((clause) => clause.matched) && tests.length > 0) {
    klass = "covered";
    severity = "none";
  } else {
    klass = "partial";
    severity = "medium";
    if (matchedClauses.some((clause) => !clause.matched)) reasons.push("unmatched-clause");
    if (tests.length === 0) reasons.push("no-test");
  }

  let confidence = klass === "contradiction" ? Math.max(...own.map((entry) => entry.confidence)) : BASE_CONFIDENCE;
  if (restsOnPython(ctx, implementation)) confidence = Math.min(confidence, PYTHON_CONFIDENCE_CAP);
  const uncertain = ctx.truncated && klass === "missing";
  if (uncertain) severity = lowerOneStep(severity);

  const contradictions = [...own, ...listed].sort((a, b) =>
    compareText(a.heuristic, b.heuristic) || compareText(a.with, b.with) || compareText(a.link ?? "", b.link ?? "") || (a.line ?? 0) - (b.line ?? 0));
  return {
    id: requirement.id,
    class: klass,
    severity,
    confidence,
    uncertain,
    reasons,
    clauses: matchedClauses,
    implementation: implementation.map(({ link, code }) => ({ link, code })),
    tests: tests.map(({ link, code }) => ({ link, code })),
    contradictions,
    stale,
    candidates
  };
}

// ---------- undocumented code ----------

function overlaps(locator, line, endLine) {
  const start = locator.startLine ?? 1;
  const end = locator.endLine ?? start;
  return start <= endLine && line <= end;
}

export function findUndocumented(ctx) {
  const endpoints = new Set();
  for (const link of ctx.links) {
    if (!["approved", "proposed"].includes(link.status)) continue;
    for (const end of [link.from, link.to]) if (isCodeRef(end)) endpoints.add(codeIdOf(end));
  }
  const locators = [];
  for (const item of ctx.itemsById.values()) {
    if (item.type === "evidence" && item.status !== "rejected" && item.locator?.path) locators.push(item.locator);
  }
  const subjects = [
    ...exportedSymbols(ctx).map((symbol) => ({ id: symbol.id, kind: symbol.kind, name: symbol.name, file: symbol.file, line: symbol.line, endLine: symbol.endLine ?? symbol.line })),
    ...ctx.routes.filter((route) => !route.isTest).map((route) => ({
      id: route.id, kind: "api", name: `${route.method} ${route.path}`, file: route.file, line: route.line, endLine: route.endLine ?? route.line
    }))
  ];
  const entries = [];
  for (const subject of subjects) {
    if (isTestFile(subject.file)) continue;
    const parentClass = subject.kind === "method" ? `${subject.file}#${subject.name.split(".")[0]}` : null;
    const documented = endpoints.has(subject.id) || endpoints.has(subject.file) || (parentClass && endpoints.has(parentClass)) ||
      locators.some((locator) => locator.path === subject.file && overlaps(locator, subject.line, subject.endLine));
    if (documented) continue;
    entries.push({
      code: `${CODE_PREFIX}${subject.id}`, kind: subject.kind, name: subject.name, path: subject.file, line: subject.line,
      severity: ctx.truncated ? lowerOneStep("low") : "low", uncertain: ctx.truncated
    });
  }
  return entries.sort((a, b) => compareText(a.code, b.code));
}

// ---------- report ----------

export function verificationStateOf(result) {
  if (result.class === "contradiction" || result.contradictions.length > 0) return "conflicted";
  if (result.class === "covered") return "verified";
  if (result.class === "stale") return "stale";
  return "unverified";
}

export function worstSeverity(report) {
  let worst = "none";
  for (const entry of [...report.requirements, ...report.undocumented]) if (rank(entry.severity) > rank(worst)) worst = entry.severity;
  return worst;
}

const prefixed = (revision) => (revision && !String(revision).startsWith("sha256:") ? `sha256:${revision}` : revision ?? null);

// The SyncReport without generatedAt (data-model "Verification cache"). `symbols` and `routes` are the evidence
// provider's facts; without them, the code graph's nodes are used.
export async function compareSpecToCode({ items, links, scan, codeGraph, symbols, routes, readText, settings = {}, storeRevision = null }) {
  const ctx = createComparisonContext({ items, links, scan, codeGraph, symbols, routes, readText, settings });
  const requirements = items
    .filter((item) => item.type === "requirement" && item.status === "approved")
    .sort((a, b) => compareText(a.id, b.id))
    .map((requirement) => classifyRequirement(ctx, requirement));
  const undocumented = findUndocumented(ctx);
  const summary = Object.fromEntries(CLASSES.map((name) => [name, 0]));
  for (const result of requirements) summary[result.class] += 1;
  summary.undocumented = undocumented.length;
  const diagnostics = [...ctx.diagnostics].sort((a, b) => compareText(a.code, b.code) || compareText(JSON.stringify(a), JSON.stringify(b)));
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    storeRevision,
    codeRevision: prefixed(scan?.revision),
    scan: { files: scan?.files?.length ?? 0, truncated: ctx.truncated },
    settings: { clauseMatchThreshold: ctx.threshold },
    requirements,
    undocumented,
    verificationState: Object.fromEntries(requirements.map((result) => [result.id, verificationStateOf(result)])),
    summary,
    diagnostics
  };
}
