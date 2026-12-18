// Human and error output for the `speccraft` CLI (specs/010-cli contract §6).
// Kept apart from src/cli.js so engine specs add a format case without touching the parser.
import { basename } from "node:path";
import { isSpecError, toErrorEnvelope } from "./spec-errors.js";
import { ID_PATTERN } from "./spec-schema.js";
import { stableStringify } from "./stable-json.js";

// Fields printed in the header lines of `show`, or not printed at all.
const SHOWN_APART = new Set(["id", "type", "status", "version", "title", "statement", "history", "reviews",
  "createdAt", "createdBy", "updatedAt", "updatedBy"]);

const lines = (rows) => (rows.length === 0 ? "" : `${rows.join("\n")}\n`);

function plain(value) {
  if (Array.isArray(value)) return value.map(plain).join(", ");
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function idFromPath(path) {
  const name = basename(path, ".json");
  return ID_PATTERN.test(name) ? name : null;
}

// Every record in a mutation result, by ID, so an update line can show the new version.
function recordsById(result) {
  const found = {};
  for (const value of Object.values(result ?? {})) {
    if (value && typeof value === "object" && typeof value.id === "string") found[value.id] = value;
  }
  return found;
}

function formatMutation(value, { dryRun }) {
  const records = recordsById(value.result);
  const rows = [];
  for (const write of value.writes ?? []) {
    const id = idFromPath(write.path);
    if (!id) continue;
    if (write.action === "create") rows.push(`${id.startsWith("CS-") ? "opened" : "created"} ${id}`);
    else if (write.action === "update") rows.push(`updated ${id}${records[id]?.version ? ` (v${records[id].version})` : ""}`);
    else if (write.action === "delete") rows.push(`removed ${id}`);
  }
  if (rows.length === 0) {
    const item = value.result?.item;
    rows.push(value.result?.deduplicated && item ? `existing ${item.id}` : "no changes");
  }
  if (dryRun) rows[0] = `dry run: ${rows[0]}`;
  for (const write of value.writes ?? []) rows.push(`  ${write.action}  ${write.path}`);
  return lines(rows);
}

function formatInit(value, { dryRun, root }) {
  if (!value.result.created) return lines([`${dryRun ? "dry run: " : ""}already initialized`]);
  const rows = [`${dryRun ? "dry run: " : ""}initialized ${root}`];
  for (const write of value.writes ?? []) rows.push(`  ${write.action}  ${write.path}`);
  return lines(rows);
}

function formatRecord(record, type) {
  const rows = [`${record.id}  ${type}  ${record.status}  v${record.version}`, `title: ${record.title}`];
  if (record.statement !== undefined) rows.push(`statement: ${record.statement}`);
  for (const key of Object.keys(record).sort()) {
    if (SHOWN_APART.has(key) || record[key] === undefined || record[key] === null) continue;
    if (Array.isArray(record[key]) && record[key].length === 0) continue;
    rows.push(`${key}: ${plain(record[key])}`);
  }
  return lines(rows);
}

function formatChangeset(changeset) {
  const rows = [
    `${changeset.id}  changeset  ${changeset.status}  v${changeset.version}`,
    `title: ${changeset.title}`,
    `rationale: ${changeset.rationale}`,
    `operations: ${changeset.operations.length}`
  ];
  for (const op of changeset.operations) rows.push(`  ${op.op}  ${op.target ?? op.item?.type ?? `${op.link?.from} -${op.link?.type}-> ${op.link?.to}`}`);
  for (const review of changeset.reviews ?? []) rows.push(`review: ${review.reviewer.kind}:${review.reviewer.id}  ${review.verdict}  ${review.comment}`);
  for (const conflict of changeset.conflicts ?? []) rows.push(`conflict: ${plain(conflict)}`);
  return lines(rows);
}

const linkLine = (link) => `${link.id}  ${link.from} -${link.type}-> ${link.to}  ${link.status}`;

function withCursor(rows, nextCursor) {
  if (nextCursor) rows.push(`next: ${nextCursor}`);
  return lines(rows);
}

function counts(map) {
  return Object.keys(map).sort().map((key) => `  ${key}  ${map[key]}`);
}

function formatStatus(value) {
  return lines([
    value.project.name,
    `schema: ${value.project.schemaVersion}`,
    "items by type:",
    ...counts(value.counts.byType),
    "items by status:",
    ...counts(value.counts.byStatus),
    `links: ${value.links.total}${Object.keys(value.links.byStatus).length ? ` (${Object.keys(value.links.byStatus).sort().map((key) => `${key} ${value.links.byStatus[key]}`).join(", ")})` : ""}`,
    `changesets: ${value.changesets.open} open, ${value.changesets.conflicted} conflicted`
  ]);
}

function formatAudit(value) {
  const rows = value.records.map((record) =>
    `${record.sequence}  ${record.createdAt}  ${record.actor?.kind}:${record.actor?.id}  ${record.operation}  ${record.target}  ${record.summary}`);
  rows.push(`chain: ${value.verified ? "verified" : "BROKEN"}`);
  return lines(rows);
}

function tokenExpiry(entry) {
  if (entry.expiresAt === null) return "no expiry";
  return `${entry.expired ? "expired" : "expires"} ${entry.expiresAt}`;
}

function formatDoctor(value) {
  return lines(value.checks.map((check) => {
    if (check.ok) return `ok    ${check.name}`;
    if (check.level === "warning") return `warn  ${check.name}  ${check.message}`;
    if (String(check.message).startsWith("skipped:")) return `skip  ${check.name}`;
    return `FAIL  ${check.name}  ${check.message}`;
  }));
}

function findingRows(findings) {
  const rows = [];
  for (const finding of findings) {
    rows.push(`${finding.id}  ${finding.severity}  ${finding.category}  ${finding.targets.join(", ")}${finding.change ? `  (${finding.change})` : ""}`);
    rows.push(`  ${finding.statement}`);
    if (finding.suggestedFix) rows.push(`  fix: ${finding.suggestedFix}`);
  }
  return rows;
}

function reviewRows(value, { dryRun }) {
  const { counts, diagnostics } = value.result;
  const rows = findingRows(value.result.findings);
  rows.push(`${dryRun ? "dry run: " : ""}${counts.created} created, ${counts.updated} updated, ${counts.reopened} reopened, ` +
    `${counts.unchanged} unchanged, ${counts.suppressed} suppressed, ${counts.autoResolved} auto-resolved`);
  for (const diagnostic of diagnostics) rows.push(`note: ${diagnostic.code}${diagnostic.path ? ` ${diagnostic.path}` : ""}: ${diagnostic.message}`);
  return rows;
}

function reverseRows(value, { dryRun }) {
  const { candidates, skipped } = value.result;
  const rows = candidates.map((candidate) => `${candidate.id}  ${candidate.type}  ${candidate.confidence}  ${candidate.key}` +
    (candidate.rejectedBefore?.length ? `  (replaces ${candidate.rejectedBefore.join(", ")})` : ""));
  for (const skip of skipped) rows.push(`skip  ${skip.reason}  ${skip.key}${skip.by.length ? `  (${skip.by.join(", ")})` : ""}`);
  rows.push(`${dryRun ? "dry run: " : ""}${candidates.length} created, ${skipped.length} skipped`);
  return rows;
}

// Spec 014: one row per requirement and undocumented entry, then the counts.
function comparisonRows(report, { dryRun = false } = {}) {
  const rows = report.requirements.map((result) => `${result.id}  ${result.class}  ${result.severity}` +
    `${result.reasons.length ? `  ${result.reasons.join(",")}` : ""}${result.uncertain ? "  (uncertain)" : ""}`);
  for (const entry of report.undocumented) rows.push(`undocumented  ${entry.severity}  ${entry.code}${entry.uncertain ? "  (uncertain)" : ""}`);
  const counts = report.summary;
  rows.push(`${dryRun ? "dry run: " : ""}${counts.covered} covered, ${counts.partial} partial, ${counts.missing} missing, ${counts.contradiction} contradiction, ` +
    `${counts.stale} stale, ${counts.unverifiable} unverifiable, ${counts.undocumented} undocumented`);
  for (const diagnostic of report.diagnostics) rows.push(`note: ${diagnostic.code}${diagnostic.message ? `: ${diagnostic.message}` : ""}`);
  return rows;
}

// Spec 016: the message line, then one row per affected item, test and open changeset.
function impactRows(report) {
  const rows = [report.message];
  for (const entry of report.changedCode) rows.push(`changed  ${entry.change}  ${entry.path}`);
  for (const entry of report.affected) {
    const links = entry.path.filter((step) => step.link).map((step) => step.link).join(",");
    rows.push(`${entry.id}  ${entry.severity}  ${entry.distance}  ${entry.linkStatus}  ${links}`);
  }
  for (const entry of report.tests) rows.push(`test  ${entry.id}  via ${entry.via}`);
  for (const entry of report.changesets) rows.push(`changeset  ${entry.id}  ${entry.targets.join(",")}  ${entry.title}`);
  if (report.truncatedDepth !== null) rows.push(`note: traversal stopped at depth ${report.truncatedDepth}`);
  return rows;
}

// Spec 016: a count line, then one row per node reached: id, distance, type, status, links on its path.
// Code nodes appear only as link endpoints and have no status.
function traceRows(result) {
  const items = result.nodes.filter((node) => node.status !== null).length;
  const code = result.nodes.length - items;
  const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const rows = [`${count(items, "item")} and ${count(code, "code node")} reached from ${result.id} (depth ${result.depth}).`];
  for (const node of result.nodes) {
    const links = node.path.filter((step) => step.link).map((step) => step.link).join(",");
    rows.push(`${node.id}  ${node.distance}  ${node.type}  ${node.status ?? "-"}  ${links}`);
  }
  if (result.truncatedDepth !== null) rows.push(`note: traversal stopped at depth ${result.truncatedDepth}`);
  return rows;
}

// Spec 017: one row per export entry (`created  specs/020-…/spec.md  REQ-0001`), with warnings below it.
function exportRows(value, { dryRun }) {
  const rows = [];
  for (const entry of value.result.entries) {
    rows.push(`${entry.action}  ${entry.path}  ${entry.id}`);
    for (const warning of entry.warnings) rows.push(`  warning: ${warning}`);
  }
  if (rows.length === 0) rows.push("no approved requirements to export");
  if (dryRun) rows.unshift("dry run: nothing written");
  return rows;
}

function importRows(value, { dryRun }) {
  const { created, unchanged, changesets, skipped } = value.result;
  const rows = [`${created.length} created, ${changesets.length} change sets, ${unchanged.length} unchanged, ${skipped.length} skipped`];
  for (const id of created) rows.push(`created  ${id}`);
  for (const id of changesets) rows.push(`opened  ${id}`);
  for (const key of unchanged) rows.push(`unchanged  ${key}`);
  for (const entry of skipped) rows.push(`skipped  ${entry.path}  ${entry.reason}`);
  if (dryRun) rows[0] = `dry run: ${rows[0]}`;
  return rows;
}

const FORMATS = {
  export: (value, options) => lines(exportRows(value, options)),
  import: (value, options) => lines(importRows(value, options)),
  agents: (value, { dryRun }) => lines([
    ...(dryRun ? ["dry run: nothing written"] : []),
    ...value.result.files.map((file) => `${file.action}  ${file.path}`)
  ]),
  impact: (value) => lines(impactRows(value)),
  trace: (value) => lines(traceRows(value)),
  // Spec 015: `--format md` (default) prints the package text only; `--format json` the whole manifest.
  context: (value, { format } = {}) => (format === "json" ? stableStringify(value) : `${value.rendered}\n`),
  sync: (value, options) => lines(comparisonRows(value.result, options)),
  verify: (value) => lines([...comparisonRows(value.report), `worst ${value.worst}, fail-on ${value.failOn}: ${value.failed ? "failed" : "passed"}`]),
  review: (value, options) => lines(reviewRows(value, options)),
  reverse: (value, options) => lines(reverseRows(value, options)),
  validate: (value) => {
    if (!value.review) return formatDoctor(value.doctor);
    return lines(reviewRows(value.review, { dryRun: true }));
  },
  findings: (value) => withCursor(value.findings.map((finding) =>
    `${finding.id}  ${finding.state}  ${finding.severity}  ${finding.title}`), value.nextCursor),
  mutation: formatMutation,
  init: formatInit,
  item: (value) => formatRecord(value.item, value.item.type),
  changeset: (value) => formatChangeset(value.changeset),
  items: (value) => withCursor(value.items.map((item) => `${item.id}  ${item.status}  ${item.title}`), value.nextCursor),
  search: (value) => lines(value.results.map((hit) => `${hit.id}  ${hit.status}  ${hit.title}`)),
  links: (value) => lines(value.links.map(linkLine)),
  changesets: (value) => lines(value.changesets.map((changeset) => `${changeset.id}  ${changeset.status}  ${changeset.title}`)),
  status: formatStatus,
  audit: formatAudit,
  doctor: formatDoctor,
  "token-create": (value) => ({ stdout: `${value.token}\n`, stderr: `Store it now. It is shown once. It expires ${value.expiresAt}.\n` }),
  "token-revoke": (value) => lines([value.revoked ? `revoked ${value.actor}` : `no token for ${value.actor}`]),
  "token-list": (value) => lines(value.map((entry) =>
    `${entry.id}  ${entry.kind}  ${entry.hasToken ? `token  ${tokenExpiry(entry)}` : "no token"}${entry.permissions ? `  ${entry.permissions.join(",")}` : ""}`))
};

// Returns { stdout, stderr } strings.
export function formatHuman(kind, value, options = {}) {
  const format = FORMATS[kind];
  if (!format) throw new TypeError(`No human format: ${kind}`);
  const output = format(value, options);
  return typeof output === "string" ? { stdout: output, stderr: "" } : output;
}

export function formatJson(value) {
  return stableStringify(value);
}

// Returns { stdout, stderr }. A non-SpecError never shows its message; the stack only with SPECCRAFT_DEBUG=1.
export function formatError(error, { json = false, debug = false } = {}) {
  const envelope = toErrorEnvelope(error);
  const stack = !isSpecError(error) && debug && error?.stack ? `${error.stack}\n` : "";
  if (json) return { stdout: stableStringify(envelope), stderr: stack };
  const { code, message, details } = envelope.error;
  let stderr = `error: ${code}: ${message}\n`;
  if (details && Object.keys(details).length > 0) stderr += `  details: ${JSON.stringify(details)}\n`;
  if (typeof details?.usage === "string") stderr += `usage: ${details.usage}\n`;
  return { stdout: "", stderr: stderr + stack };
}
