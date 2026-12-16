// Deterministic spec review (specs/012-spec-review-findings, rules in data-model.md §1-§2 and §5.2).
// Pure functions: no file, store or network access. The service loads inputs and records the drafts.

export const VAGUE_TERMS = Object.freeze([
  "quickly", "fast", "soon", "normally", "appropriate", "appropriately", "easy", "easily",
  "user-friendly", "simple", "efficient", "efficiently", "flexible", "robust", "secure",
  "reasonable", "adequate", "sufficient", "as needed", "as appropriate", "etc", "and/or",
  "some", "several", "many", "few", "minimal", "optimal", "timely", "regularly",
  "periodically", "seamless", "intuitive"
]);

export const ROLE_WORDS = Object.freeze([
  "user", "member", "customer", "admin", "administrator", "officer", "manager", "operator",
  "owner", "system", "service", "staff", "agent", "reviewer", "approver", "developer",
  "client", "guest", "visitor", "employee"
]);

export const REVIEWED_TYPES = Object.freeze(["requirement", "rule", "workflow", "entity", "actor", "api",
  "data-contract", "test-spec", "decision"]);

export const CATEGORIES = Object.freeze(["ambiguity", "incompleteness", "contradiction", "duplicate", "stale-reference",
  "partial", "missing", "stale", "unverifiable", "undocumented"]);

export const SEVERITIES = Object.freeze(["info", "low", "medium", "high", "critical"]);

export const PAIR_LIMIT = 500;

const detector = (id, category, severity, appliesTo, pair = false) => Object.freeze({ id, category, severity, appliesTo, pair });

export const DETECTORS = Object.freeze([
  detector("review.vague-term", "ambiguity", "medium", "both"),
  detector("review.missing-actor", "incompleteness", "medium", "both"),
  detector("review.missing-acceptance-criteria", "incompleteness", "medium", "both"),
  detector("review.contradiction", "contradiction", "high", "both", true),
  detector("review.duplicate", "duplicate", "medium", "both", true),
  detector("review.rule-conflict", "contradiction", "high", "item", true),
  detector("review.workflow-ambiguous-transition", "contradiction", "medium", "item"),
  detector("review.workflow-unreachable-state", "incompleteness", "medium", "item"),
  detector("review.workflow-dead-end", "incompleteness", "medium", "item"),
  detector("review.missing-error-case", "incompleteness", "low", "item"),
  detector("review.api-missing-error-response", "incompleteness", "low", "item"),
  detector("review.api-missing-authorization", "incompleteness", "medium", "item"),
  detector("review.entity-missing-identifier", "incompleteness", "low", "item"),
  detector("review.actor-missing-permissions", "incompleteness", "low", "item"),
  detector("review.stale-reference", "stale-reference", "medium", "item")
]);

const DETECTOR_BY_ID = new Map(DETECTORS.map((entry) => [entry.id, entry]));
const VAGUE_TYPES = new Set(["requirement", "rule", "workflow", "api", "data-contract", "test-spec"]);
const INACTIVE = new Set(["rejected", "deprecated"]);
const STOPWORDS = new Set(`a an the is are be to of for and or in on at by with after before only when if may can must
  not should shall will every each all any this that it its from as than then days`.split(/\s+/).filter(Boolean));
const SUFFIXES = ["ure", "ing", "ed", "es", "e", "s"];
const RESTRICTIVE = ["only when", "only if", "must not", "may not", "cannot", "shall not", "never"];
const PERMISSIVE = ["may", "can", "is allowed to"];
const ERROR_WORDS = /(?<![a-z])(?:reject|error|fail|deny|denied|invalid|not allowed|cannot|refuse)|(?<![0-9])4\d\d(?![0-9])/i;
const SECTION_HEADING = /^(#{2,4})\s+([A-Z][A-Z0-9]*-\d+)(?:\s+(.*))?$/;
const ANY_HEADING = /^(#{1,6})\s/;
const FENCE = /^(```|~~~)/;
const WEIGHTS = { info: 0.05, low: 0.1, medium: 0.25, high: 0.5, critical: 1 };
const TRACE_CATEGORIES = ["stale-reference", "stale", "partial", "unverifiable", "undocumented"];

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const phraseRegExp = (phrase) =>
  new RegExp(`(?<![A-Za-z0-9])${phrase.split(/\s+/).map(escapeRegExp).join("\\s+")}(?![A-Za-z0-9])`, "i");
const VAGUE_PATTERNS = VAGUE_TERMS.map((term) => [term, phraseRegExp(term)]);
const ROLE_PATTERN = new RegExp(`(?<![A-Za-z0-9])(?:${ROLE_WORDS.map(escapeRegExp).join("|")})s?(?![A-Za-z0-9])`, "gi");
const RESTRICTIVE_PATTERNS = RESTRICTIVE.map(phraseRegExp);
const PERMISSIVE_PATTERNS = PERMISSIVE.map(phraseRegExp);

const isBlankText = (value) => typeof value !== "string" || value.trim() === "";
const round2 = (value) => Math.round(value * 100) / 100;
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const normalizeText = (value) => String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();

// ---------- words ----------

export function stem(word) {
  for (const suffix of SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length);
  }
  return word;
}

export function contentWords(text) {
  const words = new Set();
  for (const word of String(text ?? "").toLowerCase().split(/[^a-z]+/)) {
    if (word.length < 3 || STOPWORDS.has(word)) continue;
    words.add(stem(word));
  }
  return [...words];
}

// ---------- requirement documents (data model §1) ----------

function cleanText(text) {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s+/, ""))
    .join("\n")
    .replace(/[*_`]/g, "");
}

function hasCriteria(bodyLines) {
  return bodyLines.some((line) =>
    /^\s*(?:[-*]\s*)?(Given|When|Then)\b/i.test(line) ||
    (/^\s*(#{1,6}\s|\*\*|__)/.test(line) && /acceptance criteria/i.test(line)) ||
    /^\s*(?:[-*]|\d+\.)\s+AC-\d+/.test(line));
}

function rolesIn(text) {
  return [...new Set((text.match(ROLE_PATTERN) ?? []).map((word) => word.toLowerCase().replace(/s$/, "")))].sort();
}

export function parseRequirementDoc(text, docPath) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const headings = [];
  let fenced = false;
  for (const [index, line] of lines.entries()) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const any = ANY_HEADING.exec(line);
    if (!any) continue;
    const section = SECTION_HEADING.exec(line);
    headings.push({ index, level: any[1].length, id: section?.[2] ?? null, title: (section?.[3] ?? "").trim(), section: Boolean(section) });
  }

  const sections = [];
  const diagnostics = [];
  const seen = new Set();
  for (const [position, heading] of headings.entries()) {
    if (!heading.section) continue;
    const next = headings.slice(position + 1).find((other) => other.level <= heading.level);
    const bodyLines = lines.slice(heading.index + 1, next ? next.index : lines.length);
    const startLine = heading.index + 1;
    if (seen.has(heading.id)) {
      diagnostics.push({ code: "duplicate-section-id", path: docPath, line: startLine, id: heading.id,
        message: `Section ${heading.id} appears more than once; the later one is skipped` });
      continue;
    }
    seen.add(heading.id);
    let last = bodyLines.length - 1;
    while (last >= 0 && bodyLines[last].trim() === "") last -= 1;
    const body = bodyLines.slice(0, last + 1).join("\n");
    const sectionText = cleanText(`${heading.title}\n${body}`);
    sections.push({
      id: heading.id,
      title: heading.title,
      body,
      text: sectionText,
      target: `doc:${docPath}#${heading.id}`,
      path: docPath,
      startLine,
      endLine: startLine + last + 1,
      hasAcceptanceCriteria: hasCriteria(bodyLines),
      actors: rolesIn(sectionText)
    });
  }
  if (sections.length === 0 && diagnostics.length === 0) {
    diagnostics.push({ code: "no-requirements-found", path: docPath, message: "No '## <ID> <title>' headings found" });
  }
  return { sections, diagnostics };
}

// ---------- subjects ----------

// The text detectors read for a stored item: title, statement and, for requirements, each criterion.
export function itemText(item) {
  const parts = [item.title, item.statement];
  if (item.type === "requirement") {
    for (const criterion of item.acceptanceCriteria ?? []) parts.push(criterion.given, criterion.when, criterion.then);
  }
  return parts.filter((part) => typeof part === "string").join("\n");
}

function sectionSubject(section) {
  return {
    kind: "doc", target: section.target, label: section.id, type: "requirement", text: section.text,
    statement: cleanText(section.body), section, inScope: true
  };
}

function itemSubject(item, inScope) {
  return { kind: "item", target: item.id, label: item.id, type: item.type, text: itemText(item), statement: item.statement ?? "", item, inScope };
}

const matchesAny = (text, patterns) => patterns.some((pattern) => pattern.test(text));
const isRestrictive = (text) => matchesAny(text, RESTRICTIVE_PATTERNS);
const isPermissive = (text) => !isRestrictive(text) && matchesAny(text, PERMISSIVE_PATTERNS);

// ---------- drafts ----------

function draft(id, { targets, message, suggestedFix, fingerprintKey, severity }) {
  const entry = DETECTOR_BY_ID.get(id);
  const value = {
    detector: id, category: entry.category, severity: severity ?? entry.severity, targets: [...targets].sort(compareText),
    message, suggestedFix, evidence: [], confidence: 0.6
  };
  if (fingerprintKey !== undefined) value.fingerprintKey = fingerprintKey;
  return value;
}

function vagueTerms(subject) {
  if (subject.kind === "item" && !VAGUE_TYPES.has(subject.type)) return [];
  const drafts = [];
  for (const [term, pattern] of VAGUE_PATTERNS) {
    if (!pattern.test(subject.text)) continue;
    drafts.push(draft("review.vague-term", {
      targets: [subject.target],
      message: `Vague term '${term}' has no measurable limit.`,
      suggestedFix: `Replace '${term}' with a measurable value (number and unit, a named role, or a listed set).`,
      fingerprintKey: term.toLowerCase()
    }));
  }
  return drafts;
}

function missingActor(subject, actorTitles) {
  if (subject.type !== "requirement") return [];
  if (subject.kind === "item" && Array.isArray(subject.item.actors) && subject.item.actors.length > 0) return [];
  if (rolesIn(subject.text).length > 0) return [];
  if (actorTitles.some((pattern) => pattern.test(subject.text))) return [];
  return [draft("review.missing-actor", {
    targets: [subject.target],
    message: "No actor is named. It is not clear who does this or who it is for.",
    suggestedFix: "Name the actor, for example 'The system generates a statement for each member every month.'"
  })];
}

function missingCriteria(subject) {
  if (subject.type !== "requirement") return [];
  const missing = subject.kind === "doc"
    ? !subject.section.hasAcceptanceCriteria
    : !Array.isArray(subject.item.acceptanceCriteria) || subject.item.acceptanceCriteria.length === 0;
  if (!missing) return [];
  return [draft("review.missing-acceptance-criteria", {
    targets: [subject.target], message: "No acceptance criteria.", suggestedFix: "Add at least one 'Given … When … Then …' criterion."
  })];
}

// Contradiction and duplicate checks over candidate pairs that share a content word (data model §2.4, §2.5).
function pairDrafts(subjects, wanted, diagnostics) {
  const sorted = [...subjects].sort((a, b) => compareText(a.target, b.target));
  const words = sorted.map((subject) => new Set(contentWords(subject.text)));
  const statementWords = sorted.map((subject) => new Set(contentWords(subject.statement)));
  const restrictive = sorted.map((subject) => isRestrictive(subject.text));
  const permissive = sorted.map((subject) => isPermissive(subject.text));
  const index = new Map();
  for (const [position, set] of words.entries()) {
    for (const word of set) {
      if (!index.has(word)) index.set(word, []);
      index.get(word).push(position);
    }
  }
  const drafts = [];
  let pairs = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const a = sorted[i];
    const candidates = new Set();
    for (const word of words[i]) for (const j of index.get(word)) if (j > i) candidates.add(j);
    for (const j of [...candidates].sort((x, y) => x - y)) {
      const b = sorted[j];
      if (a.kind !== b.kind || a.type !== b.type || !(a.inScope || b.inScope)) continue;
      pairs += 1;
      if (pairs > PAIR_LIMIT) {
        diagnostics.push({ code: "pair-limit-reached", limit: PAIR_LIMIT, message: `Stopped after ${PAIR_LIMIT} pairs` });
        return drafts;
      }
      if (wanted.has("review.contradiction") && a.type === "requirement") {
        const shared = [...words[i]].filter((word) => words[j].has(word)).sort(compareText);
        const order = restrictive[i] && permissive[j] ? [a, b] : restrictive[j] && permissive[i] ? [b, a] : null;
        if (order && shared.length >= 2) {
          drafts.push(draft("review.contradiction", {
            targets: [a.target, b.target],
            message: `'${order[0].label}' restricts '${shared.join(", ")}' but '${order[1].label}' allows it.`,
            suggestedFix: "Decide which rule wins and state the exception in both, or merge them.",
            fingerprintKey: shared.join(",")
          }));
        }
      }
      if (wanted.has("review.duplicate") && statementWords[i].size >= 3 && statementWords[j].size >= 3) {
        const common = [...statementWords[i]].filter((word) => statementWords[j].has(word)).length;
        const similarity = common / (statementWords[i].size + statementWords[j].size - common);
        if (similarity >= 0.8) {
          drafts.push(draft("review.duplicate", {
            targets: [a.target, b.target],
            message: `'${a.label}' and '${b.label}' say nearly the same thing (similarity ${similarity.toFixed(2)}).`,
            suggestedFix: "Merge them or state how they differ."
          }));
        }
      }
    }
  }
  return drafts;
}

function ruleConflicts(rules, inScope) {
  const byCondition = new Map();
  for (const rule of rules) {
    if (isBlankText(rule.condition)) continue;
    const key = normalizeText(rule.condition);
    if (!byCondition.has(key)) byCondition.set(key, []);
    byCondition.get(key).push(rule);
  }
  const drafts = [];
  for (const group of byCondition.values()) {
    group.sort((a, b) => compareText(a.id, b.id));
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const [a, b] = [group[i], group[j]];
        if (!(inScope.has(a.id) || inScope.has(b.id))) continue;
        if (normalizeText(a.consequence) === normalizeText(b.consequence)) continue;
        drafts.push(draft("review.rule-conflict", {
          targets: [a.id, b.id],
          message: `'${a.id}' and '${b.id}' have the same condition but different consequences.`,
          suggestedFix: "State which rule wins, or merge them."
        }));
      }
    }
  }
  return drafts;
}

function workflowDrafts(item) {
  const drafts = [];
  const transitions = Array.isArray(item.transitions) ? item.transitions : [];
  const states = Array.isArray(item.states) ? item.states : [];
  const groups = new Map();
  for (const transition of transitions) {
    if (!isBlankText(transition.guard)) continue;
    const key = `${transition.from}|${transition.trigger}`;
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(transition.to);
  }
  for (const [key, targets] of groups) {
    if (targets.size < 2) continue;
    drafts.push(draft("review.workflow-ambiguous-transition", {
      targets: [item.id], fingerprintKey: key,
      message: `Transitions from '${key.split("|")[0]}' on '${key.split("|").slice(1).join("|")}' go to ${[...targets].sort(compareText).join(", ")} with no guard.`,
      suggestedFix: "Add a guard to each transition."
    }));
  }
  if (states.some((state) => state.id === item.initialState)) {
    const reached = new Set([item.initialState]);
    const queue = [item.initialState];
    for (let head = 0; head < queue.length; head += 1) {
      for (const transition of transitions) {
        if (transition.from === queue[head] && !reached.has(transition.to)) {
          reached.add(transition.to);
          queue.push(transition.to);
        }
      }
    }
    for (const state of states) {
      if (reached.has(state.id)) continue;
      drafts.push(draft("review.workflow-unreachable-state", {
        targets: [item.id], fingerprintKey: state.id,
        message: `State '${state.id}' cannot be reached from '${item.initialState}'.`,
        suggestedFix: "Add a transition into the state or remove it."
      }));
    }
  }
  for (const state of states) {
    if (state.terminal === true || transitions.some((transition) => transition.from === state.id)) continue;
    drafts.push(draft("review.workflow-dead-end", {
      targets: [item.id], fingerprintKey: state.id,
      message: `State '${state.id}' is not terminal and has no transition out.`,
      suggestedFix: "Add a transition out, or mark it terminal."
    }));
  }
  return drafts;
}

function singleItemDrafts(item) {
  const drafts = [];
  const one = (id, message, suggestedFix) => drafts.push(draft(id, { targets: [item.id], message, suggestedFix }));
  if (item.type === "requirement" && Array.isArray(item.acceptanceCriteria) && item.acceptanceCriteria.length > 0) {
    const covered = item.acceptanceCriteria.some((criterion) => ERROR_WORDS.test(`${criterion.when ?? ""}\n${criterion.then ?? ""}`));
    if (!covered) one("review.missing-error-case", "No acceptance criterion covers a failure or rejection.", "Add a criterion for the failure case.");
  }
  if (item.type === "api") {
    if (!(item.responses ?? []).some((response) => Number(response.status) >= 400)) {
      one("review.api-missing-error-response", "No error response (status 400 or above) is listed.", "Add the error responses.");
    }
    if (isBlankText(item.authorization)) one("review.api-missing-authorization", "Authorization is not stated.", "State who may call it.");
  }
  if (item.type === "entity" && !(Array.isArray(item.identifiers) && item.identifiers.length > 0)) {
    one("review.entity-missing-identifier", "No identifying attribute is named.", "Name the identifying attribute.");
  }
  if (item.type === "actor" && ["person", "role"].includes(item.actorKind) && !(Array.isArray(item.permissions) && item.permissions.length > 0)) {
    one("review.actor-missing-permissions", "No permissions are listed.", "List what the actor may do.");
  }
  if (item.type === "workflow") drafts.push(...workflowDrafts(item));
  return drafts;
}

function staleReferences(item, byId, links) {
  const drafts = [];
  const seen = new Set();
  const add = (ref, severity, message) => {
    if (seen.has(ref)) return;
    seen.add(ref);
    drafts.push(draft("review.stale-reference", {
      targets: [item.id], fingerprintKey: ref, severity, message, suggestedFix: "Fix or remove the reference."
    }));
  };
  const missing = (ref, what) => {
    if (typeof ref === "string" && !byId.has(ref)) add(ref, "medium", `${what} '${ref}' does not exist.`);
  };
  for (const ref of item.evidence ?? []) missing(ref, "Evidence");
  if (item.type === "requirement") for (const ref of item.actors ?? []) if (/^ACT-\d+$/.test(ref)) missing(ref, "Actor");
  if (item.type === "api") {
    const refs = [item.request?.schemaRef, ...(item.responses ?? []).map((response) => response.schemaRef)];
    for (const ref of refs) if (typeof ref === "string" && /^DATA-\d+$/.test(ref)) missing(ref, "Data contract");
  }
  const inactive = (ref) => INACTIVE.has(byId.get(ref)?.status);
  for (const link of links) {
    if (link.status !== "approved") continue;
    const other = link.from === item.id ? link.to : link.to === item.id ? link.from : null;
    if (other && inactive(other)) add(other, "low", `Approved link ${link.id} points at '${other}', which is ${byId.get(other).status}.`);
  }
  if (item.type === "clarification" && inactive(item.target)) {
    add(item.target, "low", `Clarification target '${item.target}' is ${byId.get(item.target).status}.`);
  }
  return drafts;
}

const draftOrder = (a, b) =>
  compareText(a.detector, b.detector) || compareText(a.targets.join(","), b.targets.join(",")) ||
  compareText(a.fingerprintKey ?? a.message, b.fingerprintKey ?? b.message);

// items: stored items in scope; sections: parsed doc sections; allItems: every stored item; links: every link.
// Returns { drafts, diagnostics }; drafts sorted by detector, then targets.
export function runDetectors({ items = [], sections = [], allItems = [], links = [], detectorIds } = {}) {
  const wanted = new Set(detectorIds ?? DETECTORS.map((entry) => entry.id));
  const diagnostics = [];
  const active = allItems.filter((item) => !INACTIVE.has(item.status));
  const scoped = items.filter((item) => !INACTIVE.has(item.status));
  const scopedIds = new Set(scoped.map((item) => item.id));
  const byId = new Map(allItems.map((item) => [item.id, item]));
  const actorTitles = active
    .filter((item) => item.type === "actor" && !isBlankText(item.title))
    .map((item) => phraseRegExp(item.title.trim()));

  const docSubjects = sections.map(sectionSubject);
  const itemSubjects = scoped.map((item) => itemSubject(item, true));
  const drafts = [];
  for (const subject of [...docSubjects, ...itemSubjects]) {
    if (wanted.has("review.vague-term")) drafts.push(...vagueTerms(subject));
    if (wanted.has("review.missing-actor")) drafts.push(...missingActor(subject, actorTitles));
    if (wanted.has("review.missing-acceptance-criteria")) drafts.push(...missingCriteria(subject));
  }
  const pairSubjects = [...docSubjects, ...active.map((item) => itemSubject(item, scopedIds.has(item.id)))];
  drafts.push(...pairDrafts(pairSubjects, wanted, diagnostics));
  if (wanted.has("review.rule-conflict")) drafts.push(...ruleConflicts(active.filter((item) => item.type === "rule"), scopedIds));
  for (const item of scoped) {
    drafts.push(...singleItemDrafts(item).filter((entry) => wanted.has(entry.detector)));
    if (wanted.has("review.stale-reference")) drafts.push(...staleReferences(item, byId, links));
  }
  return { drafts: drafts.sort(draftOrder), diagnostics };
}

// ---------- scores (data model §5.2) ----------

export function scoreTargets({ targets = [], drafts = [], allItems = [], links = [] } = {}) {
  const byId = new Map(allItems.map((item) => [item.id, item]));
  const weightOf = (target, categories) => drafts
    .filter((entry) => entry.targets.includes(target) && categories.includes(entry.category))
    .reduce((sum, entry) => sum + (WEIGHTS[entry.severity] ?? 0), 0);
  const score = (target, categories) => round2(Math.max(0, 1 - weightOf(target, categories)));
  return [...new Set(targets)].sort(compareText).map((target) => {
    let traceability = null;
    if (!target.startsWith("doc:")) {
      const item = byId.get(target);
      const evidence = (item?.evidence ?? []).length > 0 ? 0.5 : 0;
      const linked = links.some((link) => link.status === "approved" && (link.from === target || link.to === target)) ? 0.5 : 0;
      traceability = round2(Math.max(0, evidence + linked - weightOf(target, TRACE_CATEGORIES)));
    }
    return {
      target,
      clarity: score(target, ["ambiguity"]),
      completeness: score(target, ["incompleteness", "missing"]),
      consistency: score(target, ["contradiction", "duplicate"]),
      traceability
    };
  });
}
