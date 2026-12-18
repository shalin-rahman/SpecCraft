// Spec Kit `spec.md` render and parse (specs/017-speckit-agent-interop, contracts/speckit-mapping.md).
// Pure: strings in, strings or plain objects out. File reads, writes, path checks and audit live in the service.
import { createHash } from "node:crypto";

export const EXPORT_MARKER_PATTERN = /^<!-- speccraft:export id=(\S+) version=(\d+) hash=(sha256:[0-9a-f]{64}) -->$/;
const FEATURE_TITLE = /^# Feature Specification:\s*(.+)$/;
const FR_LINE = /^- \*\*(FR-\d{3})\*\*:\s*(.+)$/;
const CLARIFICATION = /\[NEEDS CLARIFICATION:\s*([^\]]+)\]/g;
const REF_SUFFIX = /\s*\((REQ-\d{4,})\)$/;
const STORY_HEADING = /^### User Story (\d+) - (.+?) \(Priority: P(\d)\)$/;
const SCENARIO = /^\s*\d+\.\s*\*\*Given\*\*\s*(.+?),\s*\*\*When\*\*\s*(.+?),\s*\*\*Then\*\*\s*(.+)$/;
const HEADING = /^#{1,3} /;
const SLUG_LIMIT = 40;
const TITLE_LIMIT = 80;

const PRIORITY_TO_P = Object.freeze({ critical: 1, high: 1, medium: 2, low: 3 });

const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Line breaks inside a stored value become one space, so each value stays on its line.
export const oneLine = (value) => String(value ?? "").replace(/\s*\r?\n\s*/g, " ").trim();

// Spaces collapsed, as import stores statements.
export const collapse = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

export function slugify(title) {
  const slug = String(title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, SLUG_LIMIT).replace(/-+$/, "");
  return slug || "requirement";
}

// The next free three-digit folder number above every existing `NNN-` prefix.
export function nextFolderNumber(existingFolderNames) {
  let highest = 0;
  for (const name of existingFolderNames ?? []) {
    const match = /^(\d{3})-/.exec(name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return String(highest + 1).padStart(3, "0");
}

const stripBom = (text) => (text.startsWith("\uFEFF") ? text.slice(1) : text);

export function readExportMarker(text) {
  const first = stripBom(String(text ?? "")).split("\n", 1)[0].replace(/\r$/, "");
  const match = EXPORT_MARKER_PATTERN.exec(first);
  return match ? { id: match[1], version: Number(match[2]), hash: match[3] } : null;
}

// Everything after the marker line, with line endings normalized to `\n` (a Git checkout may use CRLF).
export function exportBody(text) {
  const normalized = stripBom(String(text ?? "")).replace(/\r\n/g, "\n");
  const at = normalized.indexOf("\n");
  return at < 0 ? "" : normalized.slice(at + 1);
}

export const bodyHash = (body) => `sha256:${sha256Hex(body)}`;

// True when a file's body no longer matches the hash in its marker.
export function isHandEdited(text) {
  const marker = readExportMarker(text);
  return !marker || marker.hash !== bodyHash(exportBody(text));
}

// ---------- export ----------

// `related`: { rules, requirements, entities } — approved items reached by approved links from `item`.
export function renderSpeckitSpec(item, related = {}, { folder }) {
  const rules = [...(related.rules ?? [])].sort(byId);
  const requirements = [...(related.requirements ?? [])].sort(byId);
  const entities = [...(related.entities ?? [])].sort(byId);
  const title = oneLine(item.title);
  const lines = [
    `# Feature Specification: ${title}`, "",
    `**Feature Branch**: \`${folder}\``, "",
    `**Created**: ${String(item.createdAt ?? "").slice(0, 10)}`, "",
    "**Status**: Approved", "",
    `**Input**: SpecCraft ${item.id} version ${item.version}`, "",
    "## User Scenarios & Testing", "",
    `### User Story 1 - ${title} (Priority: P${PRIORITY_TO_P[item.priority] ?? 2})`, "",
    oneLine(item.statement), ""
  ];
  if ((item.actors ?? []).length > 0) lines.push(`**Actors**: ${item.actors.map(oneLine).join(", ")}`, "");
  lines.push("**Acceptance Scenarios**:", "");
  const criteria = item.acceptanceCriteria ?? [];
  if (criteria.length === 0) lines.push("No acceptance scenarios recorded.");
  criteria.forEach((criterion, index) => {
    lines.push(`${index + 1}. **Given** ${oneLine(criterion.given)}, **When** ${oneLine(criterion.when)}, **Then** ${oneLine(criterion.then)}`);
  });
  lines.push("", "### Edge Cases", "");
  if (rules.length === 0) lines.push("- None recorded.");
  for (const rule of rules) lines.push(`- ${oneLine(rule.statement)} (${rule.id})`);
  lines.push("", "## Requirements", "", "### Functional Requirements", "", `- **FR-001**: ${oneLine(item.statement)}`);
  requirements.forEach((other, index) => {
    lines.push(`- **FR-${String(index + 2).padStart(3, "0")}**: ${oneLine(other.statement)} (${other.id})`);
  });
  if (entities.length > 0) {
    lines.push("", "### Key Entities", "");
    for (const entity of entities) lines.push(`- **${oneLine(entity.title)}**: ${oneLine(entity.statement)} (${entity.id})`);
  }
  lines.push("", "## Success Criteria", "", "### Measurable Outcomes", "");
  const outcomes = item.postconditions ?? [];
  if (outcomes.length === 0) lines.push("- **SC-001**: All acceptance scenarios pass.");
  outcomes.forEach((outcome, index) => lines.push(`- **SC-${String(index + 1).padStart(3, "0")}**: ${oneLine(outcome)}`));
  lines.push("", "## Assumptions", "");
  const assumptions = item.preconditions ?? [];
  if (assumptions.length === 0) lines.push("- None recorded.");
  for (const assumption of assumptions) lines.push(`- ${oneLine(assumption)}`);
  const body = `${lines.join("\n")}\n`;
  return `<!-- speccraft:export id=${item.id} version=${item.version} hash=${bodyHash(body)} -->\n${body}`;
}

// ---------- import ----------

const P_TO_PRIORITY = (digit) => (digit <= 1 ? "high" : digit === 2 ? "medium" : "low");

// First 80 characters of the statement, cut at the last space, without trailing punctuation.
export function titleFromStatement(statement) {
  const text = collapse(statement);
  let title = text;
  if (text.length > TITLE_LIMIT) {
    const cut = text.slice(0, TITLE_LIMIT);
    const space = cut.lastIndexOf(" ");
    title = space > 0 ? cut.slice(0, space) : cut;
  }
  title = title.replace(/[\s.,;:!?-]+$/, "");
  return title || text.slice(0, TITLE_LIMIT);
}

// Reads FR lines, user stories with Given/When/Then scenarios, and NEEDS CLARIFICATION markers.
// Lines inside HTML comments and fenced code blocks are not read. Line numbers are 1-based.
export function parseSpeckitSpec(text, { path } = {}) {
  const source = stripBom(String(text ?? ""));
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const result = { path: path ?? null, title: null, marker: readExportMarker(source), frs: [], stories: [] };
  let story = null;
  let inComment = false;
  let inFence = false;
  const closeStory = (endLine) => {
    if (!story) return;
    let end = endLine;
    while (end > story.startLine && lines[end - 1].trim() === "") end -= 1;
    story.endLine = end;
    story = null;
  };
  lines.forEach((raw, index) => {
    const lineNumber = index + 1;
    const line = raw.trimEnd();
    if (index === 0 && result.marker) return;
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      return;
    }
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;
    if (line.includes("<!--") && !line.slice(line.indexOf("<!--")).includes("-->")) {
      inComment = true;
      return;
    }
    if (HEADING.test(line)) closeStory(lineNumber - 1);
    const title = FEATURE_TITLE.exec(line);
    if (title && result.title === null) {
      result.title = title[1].trim();
      return;
    }
    const heading = STORY_HEADING.exec(line);
    if (heading) {
      story = {
        n: Number(heading[1]), title: heading[2].trim(), priority: P_TO_PRIORITY(Number(heading[3])),
        startLine: lineNumber, endLine: lineNumber, scenarios: []
      };
      result.stories.push(story);
      return;
    }
    const fr = FR_LINE.exec(line);
    if (fr) {
      const clarifications = [...fr[2].matchAll(CLARIFICATION)].map((match) => collapse(match[1])).filter(Boolean);
      let statement = collapse(fr[2].replace(CLARIFICATION, " "));
      let refId = null;
      const ref = REF_SUFFIX.exec(statement);
      if (ref) {
        refId = ref[1];
        statement = statement.slice(0, ref.index).trim();
      }
      if (!statement) statement = collapse(fr[2]);
      result.frs.push({ key: fr[1], statement, refId, startLine: lineNumber, endLine: lineNumber, clarifications });
      return;
    }
    const scenario = SCENARIO.exec(line);
    if (scenario && story) {
      story.scenarios.push({
        id: `AC-${story.n}-${story.scenarios.length + 1}`, given: scenario[1].trim(), when: scenario[2].trim(),
        then: scenario[3].trim(), line: lineNumber
      });
    }
  });
  closeStory(lines.length);
  return result;
}

// The highest story priority in the file, applied to every FR (mapping contract, the story row).
export function filePriority(parsed) {
  const order = ["high", "medium", "low"];
  let best = null;
  for (const story of parsed.stories) {
    if (best === null || order.indexOf(story.priority) < order.indexOf(best)) best = story.priority;
  }
  return best ?? "medium";
}
