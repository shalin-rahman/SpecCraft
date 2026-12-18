// HTTP adapter over the spec service (specs/011-mcp-http-adapters plan, "HTTP server"; contracts/http-routes.md).
// Order per request: static UI, rate limit, route match, token auth, id check, body, one service call.
// The actor comes only from the Bearer token (D-21); X-SpecCraft-Actor and shared-token env vars are never read.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findActorByToken } from "./actor-tokens.js";
import { loadAgents } from "./agent-permissions.js";
import { RateLimiter } from "./audit-rate-limit.js";
import { matchRoute } from "./http-routes.js";
import { resolveInsideRoot } from "./path-guard.js";
import { validateProviderConfig } from "./provider-config.js";
import { createProviderRouter } from "./provider-router.js";
import { SpecError, isSpecError, toErrorEnvelope } from "./spec-errors.js";
import { createSpecService } from "./spec-service.js";

const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const DEFAULT_RATE_LIMIT = 60;
const DEFAULT_RATE_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT_BUCKETS = 10_000;
const DEFAULT_PORT = 8787;
const DEFAULT_UI_DIR = fileURLToPath(new URL("../web/review", import.meta.url));
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,200}$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]{20,200})$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const JSON_HEADERS = Object.freeze({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
});
const CONTENT_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json"
});

export function isLoopbackAddress(address) {
  if (typeof address !== "string") return false;
  const normalized = address.toLowerCase();
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  const ipv4 = normalized.startsWith("::ffff:") ? normalized.slice(7) : normalized;
  const octets = ipv4.split(".");
  return octets.length === 4 && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255) && Number(octets[0]) === 127;
}

// Returns the token from "Bearer <token>", or null for anything else.
export function parseBearer(header) {
  if (typeof header !== "string") return null;
  const match = BEARER.exec(header);
  return match ? match[1] : null;
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, { ...JSON_HEADERS, ...headers });
  response.end(JSON.stringify(body));
}

function sendError(response, error, headers) {
  sendJson(response, error.httpStatus, toErrorEnvelope(error), headers);
}

async function readBody(request, maxBytes) {
  const tooLarge = () => new SpecError("PAYLOAD_TOO_LARGE", `Request body is larger than ${maxBytes} bytes`, { limit: maxBytes });
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    request.resume();
    throw tooLarge();
  }
  const chunks = [];
  let total = 0;
  let oversized = false;
  // Keep draining after the limit so the client can read the 413 reply.
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) {
      oversized = true;
      chunks.length = 0;
    } else if (!oversized) {
      chunks.push(chunk);
    }
  }
  if (oversized) throw tooLarge();
  const raw = Buffer.concat(chunks).toString("utf8").replace(/^﻿/, "");
  if (raw.trim() === "") return {};
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new SpecError("VALIDATION_FAILED", "Request body is not valid JSON", { fields: [{ path: "body", rule: "type", message: "must be JSON" }] });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SpecError("VALIDATION_FAILED", "Request body must be a JSON object", { fields: [{ path: "body", rule: "type", message: "must be an object" }] });
  }
  return value;
}

function mutationOptions(url, headers) {
  const key = headers["idempotency-key"];
  if (key !== undefined && (typeof key !== "string" || !IDEMPOTENCY_KEY.test(key))) {
    throw new SpecError("VALIDATION_FAILED", "Idempotency-Key must match ^[A-Za-z0-9._:-]{1,200}$", {
      fields: [{ path: "Idempotency-Key", rule: "pattern", message: "must match ^[A-Za-z0-9._:-]{1,200}$" }]
    });
  }
  const options = { dryRun: url.searchParams.get("dryRun") === "true" };
  if (key !== undefined) options.idempotencyKey = key;
  return options;
}

async function serveStatic(response, uiDir, pathname) {
  const notFound = () => sendError(response, new SpecError("NOT_FOUND", "Not found", { path: pathname }));
  let relativePath;
  try {
    relativePath = decodeURIComponent(pathname.slice("/ui/".length));
  } catch {
    return notFound();
  }
  try {
    const { absolute } = await resolveInsideRoot(uiDir, relativePath === "" ? "index.html" : relativePath, { mustExist: true });
    if (!(await stat(absolute)).isFile()) return notFound();
    const content = await readFile(absolute);
    response.writeHead(200, {
      "content-type": CONTENT_TYPES[extname(absolute).toLowerCase()] ?? "application/octet-stream",
      "content-security-policy": "default-src 'self'",
      "x-content-type-options": "nosniff",
      "cache-control": "no-cache"
    });
    return response.end(content);
  } catch {
    // Outside uiDir, missing, or unreadable: all look the same to the caller.
    return notFound();
  }
}

function checkPositive(values) {
  for (const [name, value] of Object.entries(values)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive safe integer`);
  }
}

export function createHttpServer({
  root,
  env = process.env,
  clock,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  rateLimitLimit = DEFAULT_RATE_LIMIT,
  rateLimitWindowMs = DEFAULT_RATE_WINDOW_MS,
  rateLimitMaxEntries = DEFAULT_RATE_LIMIT_BUCKETS,
  serviceFactory,
  uiDir = DEFAULT_UI_DIR,
  log = (line) => process.stderr.write(`${line}\n`)
} = {}) {
  if (typeof root !== "string" || root === "") throw new TypeError("createHttpServer needs a root directory");
  checkPositive({ maxBodyBytes, rateLimitLimit, rateLimitWindowMs, rateLimitMaxEntries });
  const repositoryRoot = resolve(root);
  const makeService = serviceFactory ?? (({ actor }) => createSpecService({ root: repositoryRoot, clock, actor }));
  const limiter = new RateLimiter({ limit: rateLimitLimit, windowMs: rateLimitWindowMs, maxEntries: rateLimitMaxEntries });
  const providerRouter = env.PROVIDER_CONFIG ? createProviderRouter(validateProviderConfig(JSON.parse(env.PROVIDER_CONFIG))) : null;

  async function handle(request, response) {
    const url = new URL(request.url ?? "/", "http://localhost");
    const { pathname } = url;
    if (request.method === "GET" && (pathname === "/" || pathname === "/ui")) {
      response.writeHead(302, { location: "/ui/", "cache-control": "no-store" });
      return response.end();
    }
    if (request.method === "GET" && pathname.startsWith("/ui/")) return serveStatic(response, uiDir, pathname);

    const rateKey = request.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    if (!limiter.allow(rateKey, now)) {
      const seconds = Math.max(1, Math.ceil(limiter.retryAfterMs(rateKey, now) / 1000));
      request.resume();
      return sendError(response, new SpecError("RATE_LIMITED", "Too many requests", { retryAfterSeconds: seconds }), {
        "retry-after": String(seconds)
      });
    }

    const match = matchRoute(request.method, pathname);
    if (!match || !match.route) {
      request.resume();
      const details = match ? { path: pathname, allowed: match.allowed } : { path: pathname };
      return sendError(response, new SpecError("NOT_FOUND", `No route ${request.method} ${pathname}`, details));
    }
    const { route, params } = match;

    let actor = null;
    if (route.auth) {
      const token = parseBearer(request.headers.authorization);
      const entry = token ? await findActorByToken(repositoryRoot, token, { now: clock ? clock() : new Date() }) : null;
      if (!entry) {
        request.resume();
        return sendError(response, new SpecError("AUTH_REQUIRED", "A valid Bearer token is required", {}));
      }
      actor = { kind: entry.kind, id: entry.id.slice(entry.kind.length + 1) };
    }
    if (route.idPattern && !route.idPattern.test(params.id)) {
      request.resume();
      throw new SpecError("VALIDATION_FAILED", `id ${params.id} does not match ${route.idPattern.source}`, {
        fields: [{ path: "id", rule: "pattern", message: `must match ${route.idPattern.source}` }]
      });
    }
    const body = request.method === "POST" || request.method === "PATCH" ? await readBody(request, maxBodyBytes) : {};
    if (request.method !== "POST" && request.method !== "PATCH") request.resume();
    const ctx = {
      root: repositoryRoot,
      actor,
      service: actor ? makeService({ actor }) : null,
      params,
      query: url.searchParams,
      body,
      headers: request.headers,
      mutation: route.mutation ? mutationOptions(url, request.headers) : {},
      providerRouter
    };
    const { status, body: replyBody } = await route.handler(ctx);
    return sendJson(response, status, replyBody);
  }

  return createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (isSpecError(error)) return sendError(response, error);
      log(`speccraft http: ${request.method} ${request.url} failed: ${error?.stack ?? error}`);
      return sendJson(response, 500, toErrorEnvelope(error));
    });
  });
}

// Binds to 127.0.0.1 unless told otherwise; refuses a non-loopback host while no actor has a token (FR-011).
export async function startHttpServer({ env = process.env, host, port, root, ...rest } = {}) {
  const bindHost = host ?? env.SPECCRAFT_HOST ?? "127.0.0.1";
  const bindPort = port ?? Number(env.SPECCRAFT_PORT ?? env.PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(bindPort) || bindPort < 0 || bindPort > 65535) {
    throw new SpecError("VALIDATION_FAILED", "port must be an integer from 0 to 65535", { fields: [{ path: "port", rule: "range", message: "must be 0-65535" }] });
  }
  if (!LOOPBACK_HOSTS.has(bindHost) && !isLoopbackAddress(bindHost)) {
    const agents = await loadAgents(root);
    if (!agents.actors.some((entry) => typeof entry.tokenHash === "string")) {
      throw new SpecError("AUTH_REQUIRED", "Run speccraft token create before binding to a non-loopback host", { host: bindHost });
    }
  }
  const server = createHttpServer({ env, root, ...rest });
  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(bindPort, bindHost, () => {
      server.off("error", reject);
      resolvePromise();
    });
  });
  const { address, port: actualPort } = server.address();
  const shown = address.includes(":") ? `[${address}]` : address;
  return { server, url: `http://${shown}:${actualPort}` };
}
