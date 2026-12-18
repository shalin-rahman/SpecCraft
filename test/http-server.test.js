import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createToken, hashToken, revokeToken } from "../src/actor-tokens.js";
import { ROUTES, matchRoute } from "../src/http-routes.js";
import { createHttpServer, parseBearer, startHttpServer } from "../src/http-server.js";
import { ERROR_CODES } from "../src/spec-errors.js";
import { FIXED_CLOCK, copyFixture } from "./helpers/spec-fixture.js";

const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

async function fixture() {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  return dir;
}

async function emptyDir() {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-http-empty-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

// Starts a server on a fixture copy (or `root`) and returns a small client.
async function start({ root, ...options } = {}) {
  const dir = root ?? await fixture();
  const base = await listen(createHttpServer({ root: dir, clock: FIXED_CLOCK, env: {}, log: () => {}, ...options }));
  async function call(method, path, { token, body, headers = {}, raw } = {}) {
    const init = { method, headers: { ...headers }, redirect: "manual" };
    if (token) init.headers.authorization = `Bearer ${token}`;
    if (raw !== undefined) init.body = raw;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers["content-type"] = "application/json";
    }
    const response = await fetch(`${base}${path}`, init);
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, headers: response.headers, body: json, text };
  }
  return { dir, base, call };
}

async function tokens(dir) {
  const agent = (await createToken(dir, { actor: "agent:a1", kind: "agent" })).token;
  const human = (await createToken(dir, { actor: "human:reviewer-1", kind: "human" })).token;
  return { agent, human };
}

const requirementBody = (extra = {}) => ({
  type: "requirement", title: "Officer list", statement: "Only branch managers count as authorized officers.", kind: "functional", ...extra
});

describe("routing and auth helpers", () => {
  test("matchRoute finds params and reports allowed methods", () => {
    const found = matchRoute("GET", "/api/items/REQ-0001");
    assert.equal(found.params.id, "REQ-0001");
    assert.equal(found.route.pattern, "/api/items/:id");
    const wrong = matchRoute("PUT", "/api/items/REQ-0001");
    assert.ok(wrong.allowed.includes("GET") && wrong.allowed.includes("PATCH"));
    assert.equal(matchRoute("GET", "/api/scan"), null);
    assert.equal(matchRoute("POST", "/api/impact").route.pattern, "/api/impact");
    assert.equal(matchRoute("GET", "/api/impact/REQ-0001").route.pattern, "/api/impact/:id");
  });

  test("parseBearer", () => {
    const token = randomBytes(32).toString("base64url");
    assert.equal(token.length, 43);
    assert.equal(parseBearer(`Bearer ${token}`), token);
    assert.equal(parseBearer("Basic abc"), null);
    assert.equal(parseBearer("Bearer "), null);
    assert.equal(parseBearer(undefined), null);
    assert.equal(parseBearer(`Bearer ${token} extra`), null);
  });
});

describe("HTTP API on the fixture", () => {
  test("health needs no auth and reports store state", async () => {
    const { call } = await start();
    const health = await call("GET", "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.status, "ok");
    assert.equal(health.body.storeInitialized, true);
    assert.equal(health.headers.get("cache-control"), "no-store");
    const empty = await start({ root: await emptyDir() });
    assert.equal((await empty.call("GET", "/api/health")).body.storeInitialized, false);
  });

  test("lists fixture requirements", async () => {
    const { dir, call } = await start();
    const { agent } = await tokens(dir);
    const list = await call("GET", "/api/items?type=requirement", { token: agent });
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some((item) => item.id === "REQ-0001"));
  });

  test("human approves, agent cannot", async () => {
    const { dir, call } = await start();
    const { agent, human } = await tokens(dir);
    const created = await call("POST", "/api/items", { token: agent, body: requirementBody() });
    assert.equal(created.status, 201, created.text);
    const id = created.body.result.item.id;
    assert.equal(created.body.result.item.status, "proposed");
    const evidence = await call("POST", "/api/evidence", {
      token: agent, body: { kind: "code", locator: { path: "src/membership.js", startLine: 1, endLine: 3 }, attachTo: id }
    });
    assert.equal(evidence.status, 201, evidence.text);
    const evidenceId = evidence.body.result.item.id;
    const approve = { action: "approve", rationale: "Matches the officer policy", evidence: [evidenceId] };
    const denied = await call("POST", `/api/items/${id}/transition`, {
      token: agent, body: approve, headers: { "x-speccraft-actor": "human:reviewer-1" }
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, "HUMAN_APPROVAL_REQUIRED");
    const approved = await call("POST", `/api/items/${id}/transition`, { token: human, body: approve });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.result.item.status, "approved");
    assert.equal(approved.body.auditRecord.actor.id, "reviewer-1");
  });

  test("removed routes are 404", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    for (const [method, path] of [["POST", "/api/scan"], ["POST", "/api/reconstruct"], ["POST", "/api/drift"], ["GET", "/api/proposals"],
      ["POST", "/api/proposals"], ["GET", "/api/proposals/PROP-1"], ["GET", "/api/v1/items"]]) {
      const reply = await call(method, path, { token: human, body: method === "POST" ? {} : undefined });
      assert.equal(reply.status, 404, `${method} ${path}`);
      assert.equal(reply.body.error.code, "NOT_FOUND");
      assert.equal(reply.body.error.details.path, path);
    }
  });

  test("wrong method is 404 with allowed", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const reply = await call("PUT", "/api/items", { token: human, body: {} });
    assert.equal(reply.status, 404);
    assert.equal(reply.body.error.code, "NOT_FOUND");
    assert.deepEqual(reply.body.error.details.allowed, ["GET", "POST"]);
  });

  test("bad JSON and non-object bodies are 400", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    for (const raw of ["{", "[]", "null", "3"]) {
      const reply = await call("POST", "/api/items", { token: human, raw, headers: { "content-type": "application/json" } });
      assert.equal(reply.status, 400, raw);
      assert.equal(reply.body.error.code, "VALIDATION_FAILED");
    }
  });

  test("bad path id and query integer are 400", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const badId = await call("GET", "/api/items/not-an-id", { token: human });
    assert.equal(badId.status, 400);
    assert.equal(badId.body.error.code, "VALIDATION_FAILED");
    assert.equal((await call("GET", "/api/changesets/REQ-0001", { token: human })).status, 400);
    assert.equal((await call("GET", "/api/items?limit=ten", { token: human })).status, 400);
    assert.equal((await call("POST", "/api/items", { token: human, body: requirementBody(), headers: { "idempotency-key": "bad key!" } })).status, 400);
  });

  test("an expired token gets the same 401 as an unknown token", async () => {
    const { dir, call } = await start();
    // Created 2026-01-01 with the default 90 days, so it expired before the server clock (FIXED_CLOCK, 2026-11-27).
    const { token } = await createToken(dir, { actor: "human:old", kind: "human" }, { clock: () => new Date("2026-01-01T00:00:00Z") });
    const expired = await call("GET", "/api/whoami", { token });
    const unknown = await call("GET", "/api/whoami", { token: "x".repeat(43) });
    assert.equal(expired.status, 401);
    assert.deepEqual(expired.body, unknown.body);
  });

  test("whoami returns the token actor", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const plain = await call("GET", "/api/whoami", { token: human });
    assert.equal(plain.status, 200);
    assert.deepEqual(plain.body, { actor: { id: "reviewer-1", kind: "human" } });
    const spoofed = await call("GET", "/api/whoami", { token: human, headers: { "x-speccraft-actor": "agent:x" } });
    assert.deepEqual(spoofed.body, plain.body);
  });

  test("create returns 201, dry run 200 with no audit", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const folder = join(dir, ".spec", "items", "requirement");
    assert.equal((await call("POST", "/api/items", { token: human, body: requirementBody() })).status, 201);
    const before = (await readdir(folder)).length;
    const dry = await call("POST", "/api/items?dryRun=true", { token: human, body: requirementBody({ title: "Dry" }) });
    assert.equal(dry.status, 200);
    assert.equal(dry.body.auditRecord, null);
    assert.ok(dry.body.writes.length > 0);
    assert.equal((await readdir(folder)).length, before);
  });

  test("idempotency key replays and mismatches", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const headers = { "idempotency-key": "create-officer-1" };
    const first = await call("POST", "/api/items", { token: human, body: requirementBody(), headers });
    const second = await call("POST", "/api/items", { token: human, body: requirementBody(), headers });
    assert.equal(first.body.result.item.id, second.body.result.item.id);
    const mismatch = await call("POST", "/api/items", { token: human, body: requirementBody({ title: "Other" }), headers });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.error.code, "IDEMPOTENCY_MISMATCH");
  });

  test("PATCH on approved item returns 202 change set", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const current = (await call("GET", "/api/items/REQ-0001", { token: human })).body.item;
    assert.equal(current.status, "approved");
    const patched = await call("PATCH", "/api/items/REQ-0001", {
      token: human, body: { patch: { title: "Close a membership" }, expectedVersion: current.version, rationale: "Clearer title" }
    });
    assert.equal(patched.status, 202, patched.text);
    assert.match(patched.body.result.changeset.id, /^CS-/);
    const stale = await call("PATCH", "/api/items/REQ-0001", {
      token: human, body: { patch: { title: "Close a membership" }, expectedVersion: current.version + 5 }
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, "VERSION_CONFLICT");
    const missing = await call("PATCH", "/api/items/REQ-0001", { token: human, body: { patch: { title: "x" } } });
    assert.equal(missing.status, 400);
  });

  test("error status follows ERROR_CODES", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const version = (await call("GET", "/api/items/REQ-0001", { token: human })).body.item.version;
    const cases = [
      ["NOT_FOUND", await call("GET", "/api/items/REQ-9999", { token: human })],
      ["VERSION_CONFLICT", await call("PATCH", "/api/items/REQ-0001", { token: human, body: { patch: { title: "x" }, expectedVersion: version + 1 } })],
      ["BUDGET_TOO_SMALL", await call("POST", "/api/context", { token: human, body: { target: "REQ-0001", budget: 200 } })]
    ];
    for (const [code, reply] of cases) {
      assert.equal(reply.body.error.code, code, reply.text);
      assert.equal(reply.status, ERROR_CODES[code].http, code);
    }
  });

  test("uninitialized store is 409", async () => {
    const dir = await emptyDir();
    const token = randomBytes(32).toString("base64url");
    await mkdir(join(dir, ".spec"));
    await writeFile(join(dir, ".spec", "agents.json"), JSON.stringify({
      actors: [{ id: "human:reviewer-1", kind: "human", createdAt: "2026-12-16T00:00:00.000Z", tokenHash: hashToken(token) }],
      defaultAgentPermissions: ["read", "propose"]
    }));
    const { call } = await start({ root: dir });
    const reply = await call("GET", "/api/items", { token });
    assert.equal(reply.status, 409);
    assert.equal(reply.body.error.code, "STORE_NOT_INITIALIZED");
  });

  test("auth is checked before store state", async () => {
    const { call } = await start({ root: await emptyDir() });
    const reply = await call("GET", "/api/items");
    assert.equal(reply.status, 401);
    assert.equal(reply.body.error.code, "AUTH_REQUIRED");
  });

  test("unknown id is 404", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    for (const path of ["/api/items/REQ-9999", "/api/changesets/CS-9999"]) {
      const reply = await call("GET", path, { token: human });
      assert.equal(reply.status, 404, path);
      assert.equal(reply.body.error.code, "NOT_FOUND");
    }
  });

  test("oversized body is 413", async () => {
    const { dir, call } = await start();
    const { human } = await tokens(dir);
    const folder = join(dir, ".spec", "items", "requirement");
    const before = (await readdir(folder)).length;
    const raw = JSON.stringify(requirementBody({ statement: "x".repeat(1_000_001) }));
    const reply = await call("POST", "/api/items", { token: human, raw, headers: { "content-type": "application/json" } });
    assert.equal(reply.status, 413);
    assert.equal(reply.body.error.code, "PAYLOAD_TOO_LARGE");
    assert.equal((await readdir(folder)).length, before);
  });

  test("static UI and redirect", async () => {
    const uiDir = await emptyDir();
    await writeFile(join(uiDir, "index.html"), "<!doctype html><title>Review</title>");
    await writeFile(join(uiDir, "app.js"), "export {};\n");
    const { call } = await start({ uiDir });
    const root = await call("GET", "/");
    assert.equal(root.status, 302);
    assert.equal(root.headers.get("location"), "/ui/");
    const index = await call("GET", "/ui/");
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type"), /^text\/html/);
    assert.equal(index.headers.get("content-security-policy"), "default-src 'self'");
    assert.match((await call("GET", "/ui/app.js")).headers.get("content-type"), /^text\/javascript/);
    for (const path of ["/ui/%2e%2e/package.json", "/ui/..%2fpackage.json", "/ui/..%5cpackage.json", "/ui/missing.html"]) {
      assert.equal((await call("GET", path)).status, 404, path);
    }
  });

  test("rate limit sends Retry-After", async () => {
    const { call } = await start({ rateLimitLimit: 2, rateLimitWindowMs: 60_000 });
    assert.equal((await call("GET", "/api/health")).status, 200);
    assert.equal((await call("GET", "/api/health")).status, 200);
    const limited = await call("GET", "/api/health");
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, "RATE_LIMITED");
    const seconds = Number(limited.headers.get("retry-after"));
    assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60, String(seconds));
    assert.equal(limited.body.error.details.retryAfterSeconds, seconds);
  });

  test("token auth", async () => {
    const { dir, call } = await start({ env: { PLATFORM_TOKEN: "p1-shared-token-value-xx", SPECCRAFT_TOKEN: "p1-shared-token-value-xx" } });
    const { agent } = await tokens(dir);
    assert.equal((await call("GET", "/api/project")).status, 401);
    const random = randomBytes(32).toString("base64url");
    const unknown = await call("GET", "/api/project", { token: random });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.text.includes(random), false);
    assert.deepEqual(unknown.body.error.details, {});
    assert.equal((await call("GET", "/api/project", { headers: { authorization: "Basic abc" } })).status, 401);
    assert.equal((await call("GET", "/api/project", { token: "p1-shared-token-value-xx" })).status, 401);
    assert.equal((await call("GET", "/api/project", { token: agent })).status, 200);
    await revokeToken(dir, { actor: "agent:a1" });
    assert.equal((await call("GET", "/api/project", { token: agent })).status, 401);
  });

  test("refuses non-loopback host without tokens", async () => {
    const dir = await fixture();
    await assert.rejects(startHttpServer({ root: dir, host: "0.0.0.0", port: 0, env: {} }), (error) => {
      assert.equal(error.code, "AUTH_REQUIRED");
      return true;
    });
    await createToken(dir, { actor: "human:reviewer-1", kind: "human" });
    const { server, url } = await startHttpServer({ root: dir, host: "0.0.0.0", port: 0, env: {}, log: () => {} });
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    assert.match(url, /^http:\/\/0\.0\.0\.0:\d+$/);
    const local = await startHttpServer({ root: await emptyDir(), port: 0, env: {} });
    cleanups.push(() => new Promise((resolve) => local.server.close(resolve)));
    assert.match(local.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test("unexpected error is 500 INTERNAL without stack", async () => {
    const dir = await fixture();
    const { human } = await tokens(dir);
    const logs = [];
    const serviceFactory = () => ({ listItems: async () => { throw new Error("boom"); } });
    const { call } = await start({ root: dir, serviceFactory, log: (line) => logs.push(line) });
    const reply = await call("GET", "/api/items", { token: human });
    assert.equal(reply.status, 500);
    assert.deepEqual(reply.body, { error: { code: "INTERNAL", message: "Internal error", details: {} } });
    assert.equal(reply.text.includes("boom"), false);
    assert.match(logs.join("\n"), /boom/);
  });

  // Deferred from spec 013 T010 (D-34): spec 011 built the route.
  test("POST /api/reverse passes paths and kinds to the service", async () => {
    const dir = await fixture();
    const { human } = await tokens(dir);
    const calls = [];
    const serviceFactory = () => ({
      reverse: async (input, options) => {
        calls.push({ input, options });
        return { result: { candidates: [], evidence: [], links: [], skipped: [] }, writes: [], auditRecord: null };
      }
    });
    const { call } = await start({ root: dir, serviceFactory });
    const reply = await call("POST", "/api/reverse?dryRun=true", {
      token: human, body: { paths: ["src/membership.js"], kinds: ["route"] }
    });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(calls, [{ input: { paths: ["src/membership.js"], kinds: ["route"] }, options: { dryRun: true } }]);
  });
});

// Read-only POST routes; their replies are not mutation envelopes.
const READ_POSTS = new Set(["POST /api/impact", "POST /api/context", "POST /api/verify", "POST /api/providers/complete"]);

describe("route coverage", () => {
  test("every route in the table is reachable", async () => {
    const { dir, call } = await start({ rateLimitLimit: 1000 });
    const { human } = await tokens(dir);
    const seen = new Map();
    const hit = async (method, pattern, path, body) => {
      const reply = await call(method, path, { token: human, body });
      seen.set(`${method} ${pattern}`, reply);
      assert.notEqual(reply.status, 404, `${method} ${path}: ${reply.text}`);
      return reply;
    };

    await hit("GET", "/api/health", "/api/health");
    await hit("GET", "/api/whoami", "/api/whoami");
    await hit("GET", "/api/project", "/api/project");
    // D-43: stores are created with the CLI only.
    assert.equal((await call("POST", "/api/init", { token: human, body: {} })).status, 404);
    await hit("GET", "/api/doctor", "/api/doctor");
    await hit("GET", "/api/audit", "/api/audit?limit=5");
    await hit("GET", "/api/providers/health", "/api/providers/health");
    await hit("POST", "/api/providers/complete", "/api/providers/complete", { prompt: "hello" });
    await hit("GET", "/api/search", "/api/search?q=membership");
    await hit("GET", "/api/items", "/api/items?type=requirement&limit=2");
    const created = await hit("POST", "/api/items", "/api/items", requirementBody());
    const id = created.body.result.item.id;
    await hit("GET", "/api/items/:id", `/api/items/${id}`);
    await hit("PATCH", "/api/items/:id", `/api/items/${id}`, { patch: { title: "Officer list v2" }, expectedVersion: 1 });
    await hit("POST", "/api/items/:id/transition", `/api/items/${id}/transition`, { action: "propose" });
    await hit("POST", "/api/items/:id/reviews", `/api/items/${id}/reviews`, { verdict: "comment", comment: "Reads well" });
    await hit("GET", "/api/links", "/api/links?from=REQ-0001");
    const link = await hit("POST", "/api/links", "/api/links", { from: id, to: "REQ-0001", type: "constrained-by", rationale: "Same policy" });
    await hit("DELETE", "/api/links/:id", `/api/links/${link.body.result.link.id}`);
    await hit("GET", "/api/trace/:id", "/api/trace/REQ-0001?depth=2");
    await hit("POST", "/api/impact", "/api/impact", { paths: ["src/membership.js"] });
    await hit("GET", "/api/impact/:id", "/api/impact/REQ-0001");
    await hit("POST", "/api/context", "/api/context", { target: "REQ-0001", budget: 4000 });
    await hit("POST", "/api/review", "/api/review", {});
    const findings = await hit("GET", "/api/findings", "/api/findings?state=all");
    const findingId = findings.body.findings[0].id;
    await hit("POST", "/api/findings/:id/resolve", `/api/findings/${findingId}/resolve`, { resolution: "fixed", rationale: "Reworded" });
    await hit("POST", "/api/reverse", "/api/reverse", {});
    await hit("POST", "/api/sync", "/api/sync", {});
    await hit("POST", "/api/verify", "/api/verify", { failOn: "none" });
    await hit("GET", "/api/changesets", "/api/changesets?status=all");
    const version = (await call("GET", "/api/items/REQ-0002", { token: human })).body.item.version;
    const changeset = await hit("POST", "/api/changesets", "/api/changesets", {
      title: "Retitle REQ-0002", rationale: "Clearer", operations: [{ op: "update", target: "REQ-0002", baseVersion: version, patch: { title: "Renew a membership" } }]
    });
    const csId = changeset.body.result.changeset.id;
    await hit("GET", "/api/changesets/:id", `/api/changesets/${csId}`);
    await hit("POST", "/api/changesets/:id/reviews", `/api/changesets/${csId}/reviews`, { verdict: "comment", comment: "Fine" });
    await hit("POST", "/api/changesets/:id/apply", `/api/changesets/${csId}/apply`);
    const clarification = await hit("POST", "/api/clarifications", "/api/clarifications", { target: "REQ-0001", question: "Which officers count?" });
    await hit("POST", "/api/clarifications/:id/answer", `/api/clarifications/${clarification.body.result.item.id}/answer`, { answer: "Branch managers" });
    await hit("POST", "/api/evidence", "/api/evidence", { kind: "human-note", excerpt: "Confirmed with the branch office" });
    await hit("POST", "/api/export/speckit", "/api/export/speckit", {});
    await hit("POST", "/api/import/speckit", "/api/import/speckit", {});
    await hit("POST", "/api/agents/generate", "/api/agents/generate", {});

    for (const route of ROUTES) assert.ok(seen.has(`${route.method} ${route.pattern}`), `no case for ${route.method} ${route.pattern}`);

    // T049a: mutation replies use the service envelope.
    for (const route of ROUTES) {
      const key = `${route.method} ${route.pattern}`;
      const reply = seen.get(key);
      if (!route.mutation || READ_POSTS.has(key) || reply.status >= 300) continue;
      assert.deepEqual(Object.keys(reply.body).sort(), ["auditRecord", "result", "writes"], key);
    }
    // Spec 017 replaced the stubs: export wrote the four approved requirements, import read them back unchanged.
    assert.equal(seen.get("POST /api/export/speckit").status, 200);
    assert.equal(seen.get("POST /api/export/speckit").body.result.entries.length, 4);
    assert.equal(seen.get("POST /api/import/speckit").body.result.unchanged.length, 4);
  });

  test("http import returns result writes auditRecord", async () => {
    const { dir, call } = await start();
    const { agent, human } = await tokens(dir);
    await mkdir(join(dir, "specs", "001-officers"), { recursive: true });
    await writeFile(join(dir, "specs", "001-officers", "spec.md"), "# Feature Specification: Officers\n\n- **FR-001**: Only branch managers approve closures.\n");
    const dry = await call("POST", "/api/import/speckit?dryRun=true", { token: agent, body: {} });
    assert.equal(dry.status, 200, dry.text);
    assert.equal(dry.body.auditRecord, null);
    const reply = await call("POST", "/api/import/speckit", { token: agent, body: { from: "specs" } });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(Object.keys(reply.body).sort(), ["auditRecord", "result", "writes"]);
    assert.equal(reply.body.result.created.length, 2, "one requirement and its doc evidence");
    assert.ok(reply.body.writes.some((write) => write.path.startsWith(".spec/items/requirement/")));
    assert.equal(reply.body.auditRecord.operation, "import");
    assert.deepEqual(reply.body.auditRecord.actor, { id: "a1", kind: "agent" });
    const unknown = await call("POST", "/api/import/speckit", { token: human, body: { source: "jira" } });
    assert.equal(unknown.status, 400);
  });
});

describe("request streaming", () => {
  test("chunked body over the limit is 413", async () => {
    const dir = await fixture();
    const { human } = await tokens(dir);
    const { base } = await start({ root: dir, maxBodyBytes: 8 });
    const target = new URL(base);
    const reply = await new Promise((resolve, reject) => {
      const request = httpRequest({
        hostname: target.hostname, port: target.port, path: "/api/items", method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${human}` }
      }, (response) => {
        const parts = [];
        response.on("data", (chunk) => parts.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(parts).toString("utf8")) }));
      });
      request.on("error", reject);
      for (const chunk of ["{\"type\"", ":\"", "requirement\"}"]) request.write(chunk);
      request.end();
    });
    assert.equal(reply.status, 413);
    assert.equal(reply.body.error.code, "PAYLOAD_TOO_LARGE");
  });
});

describe("speccraft serve process", () => {
  test("serve listens on loopback and answers health", async () => {
    const { spawn } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const dir = await fixture();
    const child = spawn(process.execPath, [fileURLToPath(new URL("../bin/speccraft.js", import.meta.url)), "serve", "--port", "0"], {
      cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
    });
    try {
      const url = await new Promise((resolve, reject) => {
        let stderr = "";
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
          const match = /SpecCraft listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(stderr);
          if (match) resolve(match[1]);
        });
        child.on("exit", (code) => reject(new Error(`serve exited ${code}: ${stderr}`)));
      });
      const health = await (await fetch(`${url}/api/health`)).json();
      assert.equal(health.storeInitialized, true);
    } finally {
      child.kill();
    }
  });

  test("serve --port rejects a non-number", async () => {
    const { runCli } = await import("./helpers/cli.js");
    const result = await runCli(["serve", "--port", "http", "--json"], { cwd: await fixture() });
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error.code, "VALIDATION_FAILED");
  });
});
