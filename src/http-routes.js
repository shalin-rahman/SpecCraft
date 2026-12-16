// HTTP route table (specs/011-mcp-http-adapters, contracts/http-routes.md §2-§3).
// Each handler reads its input from ctx and calls one service method. Removed routes (D-15) are simply absent.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SpecError } from "./spec-errors.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const ITEM_PREFIXES = "REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND";
export const ID_PATTERNS = Object.freeze({
  item: new RegExp(`^(${ITEM_PREFIXES})-\\d{4,}$`),
  link: /^LINK-\d{4,}$/,
  changeset: /^CS-\d{4,}$/,
  finding: /^FIND-\d{4,}$/,
  clarification: /^CLAR-\d{4,}$/
});

function invalid(path, message) {
  return new SpecError("VALIDATION_FAILED", `${path} ${message}`, { fields: [{ path, rule: "type", message }] });
}

// Drops undefined keys so service defaults apply.
function defined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

const text = (query, name) => query.get(name) ?? undefined;

function integer(query, name) {
  const raw = query.get(name);
  if (raw === null) return undefined;
  if (!/^-?\d{1,15}$/.test(raw)) throw invalid(name, "must be an integer");
  return Number.parseInt(raw, 10);
}

const ok = (body) => ({ status: 200, body });
// Creates answer 201, except a dry run, which wrote nothing (contract §1).
const created = (mutation) => (body) => ({ status: mutation.dryRun ? 200 : 201, body });

function route(method, pattern, handler, { auth = true, mutation = false, idPattern } = {}) {
  return Object.freeze({ method, pattern, segments: pattern.split("/").slice(1), handler, auth, mutation, idPattern });
}

export const ROUTES = Object.freeze([
  // 2.1 System
  route("GET", "/api/health", async ({ root }) => ok({
    status: "ok", version: VERSION, storeInitialized: existsSync(join(root, ".spec", "project.json"))
  }), { auth: false }),
  route("GET", "/api/whoami", async ({ actor }) => ok({ actor: { id: actor.id, kind: actor.kind } })),
  route("GET", "/api/project", async ({ service }) => ok(await service.getProject())),
  route("POST", "/api/init", async ({ service, body, mutation }) => {
    const reply = await service.init(defined({ name: body.name }), mutation);
    return { status: reply.result.created && !mutation.dryRun ? 201 : 200, body: reply };
  }, { mutation: true }),
  route("GET", "/api/doctor", async ({ service }) => ok(await service.doctor())),
  route("GET", "/api/audit", async ({ service, query }) => ok(await service.readAudit(defined({
    since: integer(query, "since"), target: text(query, "target"), limit: integer(query, "limit")
  })))),
  route("GET", "/api/providers/health", async ({ providerRouter }) => ok({
    configured: providerRouter?.providers.map(({ id, kind, enabled, priority, model }) => ({ id, kind, enabled, priority, model })) ?? []
  })),
  route("POST", "/api/providers/complete", async ({ providerRouter, body }) => {
    if (!providerRouter) throw new SpecError("PROVIDER_UNAVAILABLE", "Provider configuration is not loaded", {});
    try {
      return ok(await providerRouter.complete(body));
    } catch (error) {
      throw new SpecError("PROVIDER_UNAVAILABLE", "All configured providers failed", { failures: error?.failures ?? [] });
    }
  }),

  // 2.2 Items
  route("GET", "/api/search", async ({ service, query }) => ok(await service.search(defined({
    q: text(query, "q"), type: text(query, "type"), status: text(query, "status"), limit: integer(query, "limit")
  })))),
  route("GET", "/api/items", async ({ service, query }) => ok(await service.listItems(defined({
    type: text(query, "type"), status: text(query, "status"), source: text(query, "source"), tag: text(query, "tag"),
    limit: integer(query, "limit"), cursor: text(query, "cursor")
  })))),
  route("POST", "/api/items", async ({ service, body, mutation }) => created(mutation)(await service.createItem(body, mutation)),
    { mutation: true }),
  route("GET", "/api/items/:id", async ({ service, params }) => ok(await service.getItem(params.id)), { idPattern: ID_PATTERNS.item }),
  route("PATCH", "/api/items/:id", async ({ service, params, body, mutation }) => {
    if (body.expectedVersion === undefined) throw invalid("expectedVersion", "is required");
    const reply = await service.updateItem(params.id, body.patch, defined({
      expectedVersion: body.expectedVersion, rationale: body.rationale, ...mutation
    }));
    // An approved item is left unchanged and a change set is opened instead.
    return { status: reply.result.changeset && !mutation.dryRun ? 202 : 200, body: reply };
  }, { mutation: true, idPattern: ID_PATTERNS.item }),
  route("POST", "/api/items/:id/transition", async ({ service, params, body, mutation }) => ok(await service.transition(params.id, defined({
    action: body.action, rationale: body.rationale, evidence: body.evidence
  }), mutation)), { mutation: true, idPattern: ID_PATTERNS.item }),
  route("POST", "/api/items/:id/reviews", async ({ service, params, body, mutation }) => created(mutation)(await service.addReview(params.id, {
    verdict: body.verdict, comment: body.comment
  }, mutation)), { mutation: true, idPattern: ID_PATTERNS.item }),

  // 2.3 Links and analysis
  route("GET", "/api/links", async ({ service, query }) => ok(await service.listLinks(defined({
    from: text(query, "from"), to: text(query, "to"), type: text(query, "type"), status: text(query, "status")
  })))),
  route("POST", "/api/links", async ({ service, body, mutation }) => created(mutation)(await service.createLink(body, mutation)),
    { mutation: true }),
  route("DELETE", "/api/links/:id", async ({ service, params, mutation }) => ok(await service.removeLink(params.id, mutation)),
    { mutation: true, idPattern: ID_PATTERNS.link }),
  route("GET", "/api/trace/:id", async ({ service, params, query }) => ok(await service.trace(params.id, defined({
    depth: integer(query, "depth")
  }))), { idPattern: ID_PATTERNS.item }),
  route("POST", "/api/impact", async ({ service, body }) => ok(await service.impact({ paths: body.paths }))),
  route("GET", "/api/impact/:id", async ({ service, params }) => ok(await service.impact({ id: params.id })), { idPattern: ID_PATTERNS.item }),
  route("POST", "/api/context", async ({ service, body }) => ok(await service.buildContext(defined({
    target: body.target, task: body.task, budget: body.budget
  })))),

  // 2.4 Review, findings and code
  route("POST", "/api/review", async ({ service, body, mutation }) => ok(await service.reviewSpec(defined({
    paths: body.paths, ids: body.ids, llm: body.llm
  }), mutation)), { mutation: true }),
  route("GET", "/api/findings", async ({ service, query }) => ok(await service.listFindings(defined({
    state: text(query, "state"), severity: text(query, "severity"), category: text(query, "category"), target: text(query, "target"),
    limit: integer(query, "limit"), cursor: text(query, "cursor")
  })))),
  route("POST", "/api/findings/:id/resolve", async ({ service, params, body, mutation }) => ok(await service.resolveFinding(params.id, {
    resolution: body.resolution, rationale: body.rationale
  }, mutation)), { mutation: true, idPattern: ID_PATTERNS.finding }),
  route("POST", "/api/reverse", async ({ service, body, mutation }) => ok(await service.reverse(defined({
    paths: body.paths, kinds: body.kinds
  }), mutation)), { mutation: true }),
  route("POST", "/api/sync", async ({ service, body, mutation }) => ok(await service.sync(defined({
    paths: body.paths, full: body.full
  }), mutation)), { mutation: true }),
  route("POST", "/api/verify", async ({ service, body }) => ok(await service.verify(defined({ failOn: body.failOn })))),

  // 2.5 Change sets, clarifications, evidence
  route("GET", "/api/changesets", async ({ service, query }) => {
    const status = text(query, "status") ?? "open";
    return ok(await service.listChangesets(status === "all" ? {} : { status }));
  }),
  route("POST", "/api/changesets", async ({ service, body, mutation }) => created(mutation)(await service.createChangeset({
    title: body.title, rationale: body.rationale, operations: body.operations
  }, mutation)), { mutation: true }),
  route("GET", "/api/changesets/:id", async ({ service, params }) => ok(await service.getChangeset(params.id)),
    { idPattern: ID_PATTERNS.changeset }),
  route("POST", "/api/changesets/:id/reviews", async ({ service, params, body, mutation }) => created(mutation)(
    await service.reviewChangeset(params.id, defined({ verdict: body.verdict, comment: body.comment }), mutation)
  ), { mutation: true, idPattern: ID_PATTERNS.changeset }),
  route("POST", "/api/changesets/:id/apply", async ({ service, params, mutation }) => ok(await service.applyChangeset(params.id, mutation)),
    { mutation: true, idPattern: ID_PATTERNS.changeset }),
  route("POST", "/api/clarifications", async ({ service, body, mutation }) => created(mutation)(await service.createClarification(defined({
    target: body.target, question: body.question, tags: body.tags
  }), mutation)), { mutation: true }),
  route("POST", "/api/clarifications/:id/answer", async ({ service, params, body, mutation }) => ok(await service.answerClarification(params.id, {
    answer: body.answer
  }, mutation)), { mutation: true, idPattern: ID_PATTERNS.clarification }),
  route("POST", "/api/evidence", async ({ service, body, mutation }) => created(mutation)(await service.addEvidence(body, mutation)),
    { mutation: true }),

  // 2.6 Spec Kit and agent files (bodies and results owned by spec 017)
  route("POST", "/api/export/speckit", async ({ service, body, mutation }) => ok(await service.exportSpeckit({ ...body, ...mutation })),
    { mutation: true }),
  route("POST", "/api/import/speckit", async ({ service, body, mutation }) => ok(await service.importSpeckit({ ...body, ...mutation })),
    { mutation: true }),
  route("POST", "/api/agents/generate", async ({ service, body, mutation }) => ok(await service.generateAgentFiles({ ...body, ...mutation })),
    { mutation: true })
]);

function matchSegments(segments, parts) {
  if (segments.length !== parts.length) return null;
  const params = {};
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment.startsWith(":")) {
      if (parts[index] === "") return null;
      try {
        params[segment.slice(1)] = decodeURIComponent(parts[index]);
      } catch {
        return null;
      }
    } else if (segment !== parts[index]) {
      return null;
    }
  }
  return params;
}

// Returns { route, params }, { allowed } for a known path with another method, or null for an unknown path.
export function matchRoute(method, pathname) {
  const parts = String(pathname).split("/").slice(1);
  const allowed = [];
  for (const candidate of ROUTES) {
    const params = matchSegments(candidate.segments, parts);
    if (!params) continue;
    if (candidate.method === method) return { route: candidate, params };
    if (!allowed.includes(candidate.method)) allowed.push(candidate.method);
  }
  return allowed.length > 0 ? { allowed: allowed.sort() } : null;
}
