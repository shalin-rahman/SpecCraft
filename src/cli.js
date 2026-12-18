// The `speccraft` command (specs/010-cli, contract in contracts/cli-commands.md).
// main() parses arguments, finds the root, resolves the actor, calls one service method, prints the result
// and returns the exit code. It never calls process.exit; all I/O goes through `io`.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { createToken, listTokens, revokeToken } from "./actor-tokens.js";
import { loadAgents } from "./agent-permissions.js";
import { formatError, formatHuman, formatJson } from "./cli-format.js";
import { startHttpServer } from "./http-server.js";
import { createMcpServer } from "./mcp-server.js";
import { redactSecrets } from "./redaction.js";
import { FINDINGS_EXIT_CODE, SpecError, isSpecError } from "./spec-errors.js";
import { parseId } from "./spec-schema.js";
import { createSpecService } from "./spec-service.js";
import { watchStore } from "./spec-store.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const INPUT_LIMIT = 1024 * 1024;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,200}$/;
const FIELD_KEY = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const LINES = /^(\d+)(?:-(\d+))?$/;
const SEVERITIES = ["info", "low", "medium", "high", "critical"];
const DATA_CHECKS = ["files-valid", "audit-chain", "references", "counters", "changesets"];

const GLOBAL_OPTIONS = Object.freeze({
  json: { type: "boolean" },
  "dry-run": { type: "boolean" },
  "idempotency-key": { type: "string" },
  actor: { type: "string" },
  root: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" }
});

// ---------- small helpers ----------

function cliInvalid(path, message, details = {}) {
  return new SpecError("VALIDATION_FAILED", message, { ...details, path });
}

function existsSync(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function numberFlag(values, name) {
  if (values[name] === undefined) return undefined;
  const value = Number(values[name]);
  if (Number.isNaN(value)) throw cliInvalid(name, `--${name} must be a number`);
  return value;
}

// Drops undefined keys so service defaults apply and JSON stays stable.
function defined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

async function readJsonInput(cwd, file, shape, path = "input") {
  const absolute = resolve(cwd, file);
  let info;
  try {
    info = await stat(absolute);
  } catch {
    throw cliInvalid(path, `cannot read --${path} file ${file}`);
  }
  if (!info.isFile()) throw cliInvalid(path, `--${path} must name a file`);
  if (info.size > INPUT_LIMIT) {
    throw new SpecError("PAYLOAD_TOO_LARGE", `--${path} file is larger than ${INPUT_LIMIT} bytes`, { path, size: info.size, limit: INPUT_LIMIT });
  }
  let value;
  try {
    value = JSON.parse((await readFile(absolute, "utf8")).replace(/^﻿/, ""));
  } catch {
    throw cliInvalid(path, `--${path} file is not valid JSON`);
  }
  const ok = shape === "array" ? Array.isArray(value) : value !== null && typeof value === "object" && !Array.isArray(value);
  if (!ok) throw cliInvalid(path, `--${path} file must hold a JSON ${shape}`);
  return value;
}

function parseField(pair) {
  const at = pair.indexOf("=");
  const key = at < 0 ? pair : pair.slice(0, at);
  if (at < 0 || !FIELD_KEY.test(key)) throw cliInvalid("field", "--field must be key=value with a key matching ^[A-Za-z][A-Za-z0-9]{0,63}$", { field: key });
  const raw = pair.slice(at + 1);
  try {
    const parsed = JSON.parse(raw);
    return [key, typeof parsed === "string" ? raw : parsed];
  } catch {
    return [key, raw];
  }
}

function parseLines(value) {
  const match = LINES.exec(value);
  if (!match) throw cliInvalid("lines", "--lines must be <start> or <start>-<end>");
  const startLine = Number(match[1]);
  return { startLine, endLine: match[2] === undefined ? startLine : Number(match[2]) };
}

// ---------- exported helpers ----------

export function slugActorId(value) {
  return String(value ?? "").replace(/[^A-Za-z0-9._@-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
}

export function resolveRoot({ cwd, rootFlag }) {
  const start = resolve(cwd);
  if (rootFlag !== undefined) {
    const dir = resolve(start, rootFlag);
    let info = null;
    try {
      info = statSync(dir);
    } catch {
      // reported below
    }
    if (!info?.isDirectory()) throw cliInvalid("root", `--root ${rootFlag} is not a directory`);
    return dir;
  }
  const walkUp = (test) => {
    for (let dir = start; ; dir = dirname(dir)) {
      if (test(dir)) return dir;
      if (dirname(dir) === dir) return null;
    }
  };
  return walkUp((dir) => existsSync(join(dir, ".spec", "project.json"))) ?? walkUp((dir) => existsSync(join(dir, ".git"))) ?? start;
}

export function resolveCliActor({ env = {}, actorFlag, gitUserName = "", osUserName = "", agents } = {}) {
  const agentId = env.SPECCRAFT_AGENT_ID;
  if (typeof agentId === "string" && agentId !== "") {
    if (actorFlag !== undefined && actorFlag.startsWith("human:")) {
      throw cliInvalid("actor", "SPECCRAFT_AGENT_ID is set; cannot act as a human");
    }
    const id = slugActorId(actorFlag !== undefined ? actorFlag.replace(/^agent:/, "") : agentId);
    if (!id) throw cliInvalid("actor", "agent ID is empty after removing unsupported characters");
    return { kind: "agent", id };
  }
  if (actorFlag !== undefined) {
    const match = /^(human|agent):(.+)$/.exec(actorFlag);
    if (!match) throw cliInvalid("actor", "--actor must be <kind>:<id> with kind human or agent", { actor: actorFlag });
    const entry = (agents?.actors ?? []).find((candidate) => candidate.id === actorFlag);
    if (!entry) throw cliInvalid("actor", `${actorFlag} is not listed in .spec/agents.json`, { actor: actorFlag });
    return { kind: entry.kind, id: actorFlag.slice(entry.kind.length + 1) };
  }
  const fromGit = slugActorId(gitUserName);
  if (fromGit) return { kind: "human", id: fromGit };
  return { kind: "human", id: slugActorId(osUserName) || "unknown" };
}

export function severityAtOrAbove(severity, failOn) {
  if (failOn === "none") return false;
  const at = SEVERITIES.indexOf(severity);
  const gate = SEVERITIES.indexOf(failOn);
  return at >= 0 && gate >= 0 && at >= gate;
}

export function doctorExitCode(report) {
  const failed = new Set(report.checks.filter((check) => !check.ok).map((check) => check.name));
  if (failed.has("store-initialized")) return 6;
  if (DATA_CHECKS.some((name) => failed.has(name))) return 7;
  if (failed.has("node-version") || failed.has("lock")) return 1;
  return 0;
}

function readGitUserName(root) {
  try {
    return execFileSync("git", ["config", "user.name"], {
      cwd: root, timeout: 2000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true
    }).trim();
  } catch {
    return "";
  }
}

function readOsUserName() {
  try {
    return userInfo().username ?? "";
  } catch {
    return "";
  }
}

// ---------- command table (contract §5.1) ----------

const str = { type: "string" };
const many = { type: "string", multiple: true };
const one = (name) => ({ min: 1, max: 1, names: [name] });
const none = { min: 0, max: 0, names: [] };

const ITEM_FLAGS = {
  title: str, statement: str, tag: many, evidence: many, confidence: str, field: many, input: str
};

async function itemInput({ values, io }, { withSource }) {
  let input = values.input !== undefined ? await readJsonInput(io.cwd, values.input, "object") : {};
  input = { ...input };
  for (const pair of values.field ?? []) {
    const [key, value] = parseField(pair);
    input[key] = value;
  }
  Object.assign(input, defined({
    title: values.title,
    statement: values.statement,
    tags: values.tag,
    evidence: values.evidence,
    source: withSource ? values.source : undefined,
    confidence: numberFlag(values, "confidence")
  }));
  return input;
}

const isLinkId = (id) => parseId(id)?.prefix === "LINK";
const isChangesetId = (id) => parseId(id)?.prefix === "CS";

function transitionCommand(action, { links, evidence = false }) {
  return {
    path: [action],
    positionals: one("id"),
    options: { rationale: str, ...(evidence ? { evidence: many } : {}) },
    mutation: true,
    format: "mutation",
    summary: `${action[0].toUpperCase()}${action.slice(1)} an item${links ? " or link" : ""}`,
    run({ service, values, positionals: [id], options }) {
      const body = { action, rationale: values.rationale, evidence: values.evidence ?? [] };
      if (isLinkId(id)) {
        if (!links) throw cliInvalid("id", `${action} does not apply to links`);
        return service.transitionLink(id, body, options);
      }
      return service.transition(id, body, options);
    }
  };
}

function failOnFlag(values) {
  const failOn = values["fail-on"] ?? "high";
  if (failOn !== "none" && !SEVERITIES.includes(failOn)) {
    throw cliInvalid("fail-on", `--fail-on must be one of: ${[...SEVERITIES, "none"].join(", ")}`);
  }
  return failOn;
}

const findingsExitCode = (findings, values) =>
  (findings.some((finding) => severityAtOrAbove(finding.severity, failOnFlag(values))) ? FINDINGS_EXIT_CODE : 0);

// Review paths are given relative to the working directory; the service wants them relative to the root.
const rootRelative = (root, cwd, path) => relative(root, resolve(cwd, path)).split(sep).join("/");

function requireHumanForTokens(actor) {
  if (actor.kind !== "human") {
    throw new SpecError("PERMISSION_DENIED", `${actor.id} may not manage tokens; only a human may`, { actor: actor.id, permission: "token" });
  }
}

export const COMMANDS = Object.freeze([
  {
    path: ["init"], positionals: none, options: { name: str }, mutation: true, needsStore: false, format: "init",
    summary: "Create the .spec/ store at the repository root",
    run: ({ service, values, options }) => service.init(defined({ name: values.name }), options)
  },
  {
    path: ["status"], positionals: none, options: {}, format: "status",
    summary: "Show the project name and item counts",
    run: ({ service }) => service.getProject()
  },
  {
    path: ["list"], positionals: none, format: "items",
    options: { type: str, status: str, source: str, tag: str, limit: str, cursor: str },
    summary: "List items",
    run: ({ service, values }) => service.listItems(defined({
      type: values.type, status: values.status, source: values.source, tag: values.tag,
      limit: numberFlag(values, "limit"), cursor: values.cursor
    }))
  },
  {
    path: ["search"], positionals: one("query"), options: { type: str, status: str, limit: str }, format: "search",
    summary: "Search item titles, statements and tags",
    run: ({ service, values, positionals: [q] }) => service.search(defined({
      q, type: values.type, status: values.status, limit: numberFlag(values, "limit")
    }))
  },
  {
    path: ["show"], positionals: one("id"), options: { type: str }, format: "item",
    summary: "Show one item",
    run: ({ service, values, positionals: [id] }) => service.getItem(id, defined({ type: values.type }))
  },
  {
    path: ["add"], positionals: one("type"), options: { ...ITEM_FLAGS, source: str }, mutation: true, format: "mutation",
    summary: "Create an item",
    async run(ctx) {
      const input = await itemInput(ctx, { withSource: true });
      input.type = ctx.positionals[0];
      return ctx.service.createItem(input, ctx.options);
    }
  },
  {
    path: ["edit"], positionals: one("id"), options: { ...ITEM_FLAGS, rationale: str }, mutation: true, format: "mutation",
    summary: "Edit an item; an approved item gets a change set",
    async run(ctx) {
      const patch = await itemInput(ctx, { withSource: false });
      return ctx.service.updateItem(ctx.positionals[0], patch, defined({ ...ctx.options, rationale: ctx.values.rationale }));
    }
  },
  transitionCommand("propose", { links: false }),
  transitionCommand("approve", { links: true, evidence: true }),
  transitionCommand("reject", { links: true }),
  transitionCommand("deprecate", { links: false }),
  transitionCommand("rework", { links: false }),
  {
    path: ["review", "add"], positionals: one("id"), options: { verdict: str, comment: str }, mutation: true, format: "mutation",
    summary: "Review an item or change set",
    run({ service, values, positionals: [id], options }) {
      const body = { verdict: values.verdict, comment: values.comment };
      return isChangesetId(id) ? service.reviewChangeset(id, body, options) : service.addReview(id, body, options);
    }
  },
  {
    path: ["link"], positionals: { min: 2, max: 2, names: ["from", "to"] },
    options: { type: str, evidence: many, rationale: str }, mutation: true, format: "mutation",
    summary: "Link two items",
    run({ service, values, positionals: [from, to], options }) {
      if (values.type === undefined) throw cliInvalid("type", "--type is required");
      return service.createLink(defined({ from, to, type: values.type, evidence: values.evidence, rationale: values.rationale }), options);
    }
  },
  {
    path: ["links"], positionals: none, options: { from: str, to: str, type: str, status: str }, format: "links",
    summary: "List links",
    run: ({ service, values }) => service.listLinks(defined({ from: values.from, to: values.to, type: values.type, status: values.status }))
  },
  {
    path: ["unlink"], positionals: one("LINK-id"), options: {}, mutation: true, format: "mutation",
    summary: "Remove a link",
    run: ({ service, positionals: [id], options }) => service.removeLink(id, options)
  },
  {
    path: ["changeset", "create"], positionals: none, options: { title: str, rationale: str, input: str }, mutation: true, format: "mutation",
    summary: "Open a change set from a JSON array of operations",
    async run({ service, values, io, options }) {
      if (values.input === undefined) throw cliInvalid("input", "--input <ops.json> is required");
      const operations = await readJsonInput(io.cwd, values.input, "array");
      return service.createChangeset(defined({ title: values.title, rationale: values.rationale, operations }), options);
    }
  },
  {
    path: ["changeset", "list"], positionals: none, options: { status: str }, format: "changesets",
    summary: "List change sets",
    run: ({ service, values }) => service.listChangesets(defined({ status: values.status }))
  },
  {
    path: ["changeset", "show"], positionals: one("CS-id"), options: {}, format: "changeset",
    summary: "Show a change set",
    run: ({ service, positionals: [id] }) => service.getChangeset(id)
  },
  {
    path: ["changeset", "review"], positionals: one("CS-id"), options: { verdict: str, comment: str }, mutation: true, format: "mutation",
    summary: "Review a change set",
    run: ({ service, values, positionals: [id], options }) =>
      service.reviewChangeset(id, { verdict: values.verdict, comment: values.comment }, options)
  },
  {
    path: ["changeset", "apply"], positionals: one("CS-id"), options: {}, mutation: true, format: "mutation",
    summary: "Apply an approved change set",
    run: ({ service, positionals: [id], options }) => service.applyChangeset(id, options)
  },
  {
    path: ["clarify"], positionals: { min: 2, max: 2, names: ["id", "question"] }, options: { tag: many }, mutation: true, format: "mutation",
    summary: "Ask a clarification question about an item",
    run: ({ service, values, positionals: [target, question], options }) =>
      service.createClarification({ target, question, tags: values.tag ?? [] }, options)
  },
  {
    path: ["clarify", "answer"], positionals: one("CLAR-id"), options: { answer: str }, mutation: true, format: "mutation",
    summary: "Answer a clarification",
    run: ({ service, values, positionals: [id], options }) => service.answerClarification(id, { answer: values.answer }, options)
  },
  {
    path: ["evidence", "add"], positionals: none, mutation: true, format: "mutation",
    options: { kind: str, path: str, lines: str, symbol: str, url: str, excerpt: str, model: str, "attach-to": str },
    summary: "Record evidence",
    run({ service, values, options }) {
      const lines = values.lines === undefined ? {} : parseLines(values.lines);
      const locator = defined({ path: values.path, ...lines, symbol: values.symbol, url: values.url });
      return service.addEvidence(defined({
        kind: values.kind,
        locator: Object.keys(locator).length ? locator : undefined,
        excerpt: values.excerpt,
        model: values.model,
        attachTo: values["attach-to"]
      }), options);
    }
  },
  {
    path: ["audit"], positionals: none, options: { since: str, target: str, limit: str }, format: "audit",
    summary: "Show audit records and the chain state",
    run: ({ service, values }) => service.readAudit(defined({
      since: numberFlag(values, "since"), target: values.target, limit: numberFlag(values, "limit")
    }))
  },
  {
    path: ["doctor"], positionals: none, options: {}, needsStore: false, format: "doctor",
    summary: "Check store health",
    run: ({ service }) => service.doctor(),
    exitCode: doctorExitCode
  },
  {
    path: ["review"], positionals: { min: 0, max: 200, names: ["paths…"] }, mutation: true, format: "review",
    options: { ids: str, llm: { type: "boolean" }, "fail-on": str },
    summary: "Review requirement documents, or stored items, and record findings",
    run({ service, values, positionals, root, io, options }) {
      failOnFlag(values);
      const ids = values.ids === undefined ? undefined : values.ids.split(",").map((id) => id.trim()).filter(Boolean);
      return service.reviewSpec(defined({
        paths: positionals.length ? positionals.map((path) => rootRelative(root, io.cwd, path)) : undefined,
        ids,
        llm: values.llm
      }), options);
    },
    exitCode: (value, values) => findingsExitCode(value.result.findings, values)
  },
  {
    path: ["validate"], positionals: none, options: { "fail-on": str }, format: "validate",
    summary: "Check store health and review stored items without writing",
    async run({ service, values }) {
      failOnFlag(values);
      const doctor = await service.doctor();
      if (doctorExitCode(doctor) !== 0) return { doctor, review: null };
      return { doctor, review: await service.reviewSpec({}, { dryRun: true }) };
    },
    exitCode: (value, values) => doctorExitCode(value.doctor) || findingsExitCode(value.review.result.findings, values)
  },
  {
    path: ["findings"], positionals: none, format: "findings",
    options: { state: str, severity: str, category: str, target: str, limit: str, cursor: str },
    summary: "List review findings",
    run: ({ service, values }) => service.listFindings(defined({
      state: values.state, severity: values.severity, category: values.category, target: values.target,
      limit: numberFlag(values, "limit"), cursor: values.cursor
    }))
  },
  {
    path: ["findings", "resolve"], positionals: one("FIND-id"), options: { resolution: str, rationale: str }, mutation: true, format: "mutation",
    summary: "Resolve a finding as fixed, accepted-risk or false-positive",
    run: ({ service, values, positionals: [id], options }) =>
      service.resolveFinding(id, { resolution: values.resolution, rationale: values.rationale }, options)
  },
  {
    path: ["reverse"], positionals: { min: 0, max: 100, names: ["paths…"] }, mutation: true, format: "reverse",
    options: { kinds: str },
    summary: "Propose candidate items from routes, exported functions and tests",
    run({ service, values, positionals, root, io, options }) {
      const kinds = values.kinds === undefined ? undefined : values.kinds.split(",").map((kind) => kind.trim()).filter(Boolean);
      return service.reverse(defined({
        paths: positionals.length ? positionals.map((path) => rootRelative(root, io.cwd, path)) : undefined,
        kinds
      }), options);
    }
  },
  {
    path: ["sync"], positionals: none, options: { full: { type: "boolean" }, paths: str }, mutation: true, format: "sync",
    summary: "Compare approved requirements with the code and record findings",
    run({ service, values, root, io, options }) {
      const paths = values.paths === undefined ? undefined
        : values.paths.split(",").map((path) => path.trim()).filter(Boolean).map((path) => rootRelative(root, io.cwd, path));
      return service.sync(defined({ paths, full: values.full }), options);
    }
  },
  {
    path: ["impact"], positionals: { min: 0, max: 1, names: ["ID"] }, options: { paths: str, changed: { type: "boolean" } },
    format: "impact",
    summary: "Show what a change to an item or to files may affect (give an ID, --paths or --changed)",
    run({ service, values, positionals, root, io }) {
      const input = {};
      if (positionals.length > 0) input.id = positionals[0];
      if (values.paths !== undefined) {
        input.paths = values.paths.split(",").map((path) => path.trim()).filter(Boolean).map((path) => rootRelative(root, io.cwd, path));
      }
      if (values.changed) input.changed = true;
      return service.impact(input);
    }
  },
  {
    path: ["trace"], positionals: one("ID"), options: { depth: str }, format: "trace",
    summary: "Follow approved and proposed links from an item, up to --depth steps (1-8, default 3)",
    run: ({ service, values, positionals: [id] }) => service.trace(id, defined({ depth: numberFlag(values, "depth") }))
  },
  {
    path: ["context"], positionals: one("ID"), options: { budget: str, task: str, format: str }, format: "context",
    summary: "Build a token-budgeted context package for an item (--format md|json, default md)",
    run({ service, values, positionals: [target] }) {
      if (values.format !== undefined && !["md", "json"].includes(values.format)) throw cliInvalid("format", "--format must be md or json");
      return service.buildContext(defined({ target, budget: numberFlag(values, "budget"), task: values.task }));
    }
  },
  {
    path: ["verify"], positionals: none, options: { "fail-on": str }, format: "verify",
    summary: "Compare requirements with the code without recording findings; exit 10 at --fail-on",
    run: ({ service, values }) => service.verify(defined({ failOn: values["fail-on"] })),
    exitCode: (value) => (value.failed ? FINDINGS_EXIT_CODE : 0)
  },
  {
    path: ["export"], positionals: none, mutation: true, format: "export",
    options: { target: str, out: str, ids: str, force: { type: "boolean" } },
    summary: "Write approved requirements as Spec Kit specs/<NNN>-<slug>/spec.md files (--target speckit)",
    run({ service, values, root, io, options }) {
      if (values.target !== "speckit") throw cliInvalid("target", "--target speckit is required; it is the only export target");
      const ids = values.ids === undefined ? undefined : values.ids.split(",").map((id) => id.trim()).filter(Boolean);
      return service.exportSpeckit(defined({
        out: values.out === undefined ? undefined : rootRelative(root, io.cwd, values.out) || ".",
        ids, force: values.force, ...options
      }));
    }
  },
  {
    path: ["import"], positionals: none, mutation: true, format: "import",
    options: { source: str, from: str },
    summary: "Read Spec Kit specs/*/spec.md files as proposed items (--source speckit)",
    run({ service, values, root, io, options }) {
      if (values.source !== "speckit") throw cliInvalid("source", "--source speckit is required; it is the only import source");
      return service.importSpeckit(defined({
        from: values.from === undefined ? undefined : rootRelative(root, io.cwd, values.from) || ".", ...options
      }));
    }
  },
  {
    path: ["agents", "generate"], positionals: none, mutation: true, format: "agents",
    options: { target: str },
    summary: "Write the SpecCraft section into AGENTS.md and CLAUDE.md (--target agents|claude for one)",
    run: ({ service, values, options }) => service.generateAgentFiles(defined({
      targets: values.target === undefined ? undefined : [values.target], ...options
    }))
  },
  {
    path: ["token", "create"], positionals: none, options: { kind: str, expires: str }, tokenCommand: true, format: "token-create", noRedact: true,
    summary: "Create an HTTP token for an actor (shown once)",
    run({ values, root, actor, io }) {
      requireHumanForTokens(actor);
      if (values.actor === undefined) throw cliInvalid("actor", "--actor <kind:id> is required");
      if (values.kind === undefined) throw cliInvalid("kind", "--kind human|agent is required");
      const expiresInDays = values.expires === undefined ? undefined : (/^\d+$/.test(values.expires) ? Number(values.expires) : Number.NaN);
      return createToken(root, { actor: values.actor, kind: values.kind, expiresInDays }, { clock: io.clock, by: actor });
    }
  },
  {
    path: ["token", "revoke"], positionals: none, options: {}, tokenCommand: true, format: "token-revoke",
    summary: "Remove an actor's HTTP token",
    run({ values, root, actor, io }) {
      requireHumanForTokens(actor);
      if (values.actor === undefined) throw cliInvalid("actor", "--actor <kind:id> is required");
      return revokeToken(root, { actor: values.actor }, { clock: io.clock, by: actor });
    }
  },
  {
    path: ["token", "list"], positionals: none, options: {}, tokenCommand: true, format: "token-list",
    summary: "List actors and whether each has a token",
    run: ({ root, io }) => listTokens(root, { clock: io.clock })
  },
  {
    path: ["serve"], positionals: none, options: { host: str, port: str }, needsStore: false, longRunning: true,
    summary: "Start the HTTP API (127.0.0.1:8787 by default)",
    async run({ root, values, io, err }) {
      let port;
      if (values.port !== undefined) {
        if (!/^\d{1,5}$/.test(values.port)) throw cliInvalid("port", "--port must be an integer from 0 to 65535");
        port = Number(values.port);
      }
      const { server, url } = await startHttpServer({ root, env: io.env, clock: io.clock, host: values.host, port });
      err(`SpecCraft listening on ${url}\n`);
      await new Promise((resolveClosed) => server.once("close", resolveClosed));
      return 0;
    }
  },
  {
    path: ["mcp"], positionals: none, options: {}, needsStore: false, longRunning: true,
    summary: "Run the MCP server on stdin and stdout",
    async run({ root, io, err }) {
      const server = createMcpServer({
        serviceFactory: ({ actor }) => createSpecService({ root, clock: io.clock, actor }),
        input: io.stdin, output: io.stdout, env: io.env, log: (line) => err(`${line}\n`)
      });
      await server.done;
      return 0;
    }
  }
].map((command) => Object.freeze(command)));

// ---------- usage ----------

function usageOf(command) {
  const positionals = command.positionals.names.map((name, index) => (index < command.positionals.min ? `<${name}>` : `[${name}]`));
  const flags = Object.entries(command.options).map(([name, option]) =>
    `[--${name}${option.type === "string" ? " <value>" : ""}]${option.multiple ? "..." : ""}`);
  return ["speccraft", ...command.path, ...positionals, ...flags].join(" ");
}

function commandList(commands) {
  const width = Math.max(...commands.map((command) => command.path.join(" ").length));
  const rows = commands.map((command) => `  ${command.path.join(" ").padEnd(width)}  ${command.summary ?? ""}`.trimEnd());
  return [
    "Usage: speccraft <command> [options]",
    "",
    "Commands:",
    ...rows,
    "",
    "Global options: --json, --dry-run, --idempotency-key <key>, --actor <kind:id>, --root <path>, --help, --version",
    ""
  ].join("\n");
}

function matchCommand(commands, argv) {
  let best = null;
  for (const command of commands) {
    const fits = command.path.every((word, index) => argv[index] === word);
    if (fits && (!best || command.path.length > best.path.length)) best = command;
  }
  return best;
}

// ---------- main ----------

function writer(stream) {
  return (text) => {
    if (!text) return;
    try {
      stream.write(text);
    } catch (error) {
      if (error?.code !== "EPIPE") throw error;
    }
  };
}

let processStdoutGuarded = false;
function guardProcessStdout(stream) {
  // A closed pipe (`speccraft list | head`) reports EPIPE as an async error event.
  if (stream !== process.stdout || processStdoutGuarded) return;
  processStdoutGuarded = true;
  process.stdout.on("error", (error) => {
    if (error?.code !== "EPIPE") throw error;
  });
}

// Moves global flags written before the command (`speccraft --root x list`) to after the command words.
function liftLeadingGlobals(argv) {
  const lifted = [];
  let index = 0;
  while (index < argv.length && argv[index].startsWith("--")) {
    const [name, inline] = argv[index].slice(2).split("=", 2);
    const option = GLOBAL_OPTIONS[name];
    if (!option || name === "help" || name === "version") break;
    const takesValue = option.type === "string" && inline === undefined;
    lifted.push(...argv.slice(index, index + (takesValue ? 2 : 1)));
    index += takesValue ? 2 : 1;
  }
  if (lifted.length === 0 || index >= argv.length) return argv;
  const rest = argv.slice(index);
  const words = [];
  while (words.length < rest.length && !rest[words.length].startsWith("-")) words.push(rest[words.length]);
  return [...words, ...lifted, ...rest.slice(words.length)];
}

async function runCommand(rawArgv, io, out, err) {
  const argv = liftLeadingGlobals(rawArgv);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    out(commandList(io.commands));
    return { code: 0 };
  }
  if (argv[0] === "--version" || argv[0] === "-v") {
    out(`${VERSION}\n`);
    return { code: 0 };
  }
  const command = matchCommand(io.commands, argv);
  if (!command) {
    throw new SpecError("VALIDATION_FAILED", `Unknown command: ${argv[0]}`, { command: argv[0], usage: "speccraft --help" });
  }
  let parsed;
  try {
    parsed = parseArgs({
      args: argv.slice(command.path.length),
      options: { ...GLOBAL_OPTIONS, ...command.options },
      strict: true,
      allowPositionals: true
    });
  } catch (error) {
    throw new SpecError("VALIDATION_FAILED", String(error.message).split("\n")[0], { usage: usageOf(command) });
  }
  const { values, positionals } = parsed;
  const json = values.json === true;
  if (values.help) {
    out(`Usage: ${usageOf(command)}\n`);
    return { code: 0, json };
  }
  if (values.version) {
    out(`${VERSION}\n`);
    return { code: 0, json };
  }
  const { min, max } = command.positionals;
  if (positionals.length < min || positionals.length > max) {
    throw new SpecError("VALIDATION_FAILED", `${command.path.join(" ")} takes ${min === max ? min : `${min}-${max}`} argument(s)`, {
      usage: usageOf(command)
    });
  }

  const dryRun = values["dry-run"] === true;
  const idempotencyKey = values["idempotency-key"];
  if (command.tokenCommand && (dryRun || idempotencyKey !== undefined)) {
    throw cliInvalid("options", "--dry-run and --idempotency-key are not accepted on token commands");
  }
  if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw cliInvalid("idempotency-key", "--idempotency-key must match ^[A-Za-z0-9._:-]{1,200}$");
  }
  if (!command.mutation && !command.tokenCommand && (dryRun || idempotencyKey !== undefined)) {
    err(`note: --dry-run and --idempotency-key have no effect on ${command.path.join(" ")}\n`);
  }

  const root = resolveRoot({ cwd: io.cwd, rootFlag: values.root });
  if (command.needsStore !== false && !existsSync(join(root, ".spec", "project.json"))) {
    throw new SpecError("STORE_NOT_INITIALIZED", "No SpecCraft store here; run speccraft init first", {});
  }

  // serve and mcp pick their actor per request or per session (spec 011), so no CLI actor is resolved for them.
  // They also watch the store folders, so repeated reads reuse folder snapshots (specs/020-store-read-snapshots).
  if (command.longRunning) {
    const watcher = io.env.SPECCRAFT_STORE_WATCH === "0" ? null : watchStore(root);
    try {
      return { code: await command.run({ root, values, io, err }) };
    } finally {
      watcher?.close();
    }
  }

  // On token commands --actor names the token's actor; the person running is resolved without it (contract §5.1).
  const actorFlag = command.tokenCommand ? undefined : values.actor;
  const agentEnv = typeof io.env.SPECCRAFT_AGENT_ID === "string" && io.env.SPECCRAFT_AGENT_ID !== "";
  const needsLocalName = !agentEnv && actorFlag === undefined;
  const actor = resolveCliActor({
    env: io.env,
    actorFlag,
    agents: !agentEnv && actorFlag !== undefined ? await loadAgents(root) : undefined,
    gitUserName: needsLocalName ? (io.gitUserName ?? readGitUserName(root)) : "",
    osUserName: needsLocalName ? (io.osUserName ?? readOsUserName()) : ""
  });

  const service = createSpecService({ root, clock: io.clock, actor });
  const options = command.mutation ? defined({ dryRun: dryRun || undefined, idempotencyKey }) : undefined;
  const value = await command.run({ service, values, positionals, root, actor, io, options });

  if (json) out(formatJson(value));
  else {
    const printed = formatHuman(command.format, value, { dryRun, root, format: values.format });
    const clean = (text) => (command.noRedact ? text : redactSecrets(text, { env: io.env }));
    out(clean(printed.stdout));
    err(clean(printed.stderr));
  }
  return { code: command.exitCode ? command.exitCode(value, values) : 0, json };
}

export async function main(argv, io = {}) {
  const context = {
    cwd: io.cwd ?? process.cwd(),
    env: io.env ?? process.env,
    stdout: io.stdout ?? process.stdout,
    stderr: io.stderr ?? process.stderr,
    stdin: io.stdin ?? process.stdin,
    clock: io.clock ?? (() => new Date()),
    // Test-only overrides (plan "Test Plan"): a command table, and the Git and OS user names.
    commands: io.commands ?? COMMANDS,
    gitUserName: io.gitUserName,
    osUserName: io.osUserName
  };
  guardProcessStdout(context.stdout);
  const out = writer(context.stdout);
  const err = writer(context.stderr);
  try {
    return (await runCommand(argv, context, out, err)).code;
  } catch (error) {
    const printed = formatError(error, { json: argv.includes("--json"), debug: context.env.SPECCRAFT_DEBUG === "1" });
    out(printed.stdout);
    err(redactSecrets(printed.stderr, { env: context.env }));
    return isSpecError(error) ? error.exitCode : 1;
  }
}
