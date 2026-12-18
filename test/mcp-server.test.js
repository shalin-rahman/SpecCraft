import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { PROTOCOL_VERSION, agentIdFor, createMcpServer, listToolNames } from "../src/mcp-server.js";
import { createSpecService } from "../src/spec-service.js";
import { FIXED_CLOCK, copyFixture, writeAgents } from "./helpers/spec-fixture.js";

const BIN = fileURLToPath(new URL("../bin/speccraft.js", import.meta.url));
const CONTRACT_ORDER = ["spec-project-get", "spec-search", "spec-requirement-get", "spec-item-get", "spec-item-list", "spec-trace",
  "spec-impact", "spec-context-build", "spec-findings-list", "spec-changeset-get", "spec-item-propose", "spec-item-update",
  "spec-link-propose", "spec-changeset-create", "spec-review-add", "spec-clarification-ask", "spec-evidence-add",
  "spec-review-run", "spec-sync-run"];

const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

async function fixture() {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  return dir;
}

// Reads reply lines from a stream in order; `next()` resolves with the next parsed line.
function lineReader(stream) {
  const lines = [];
  const waiting = [];
  createInterface({ input: stream, crlfDelay: Infinity }).on("line", (line) => {
    const resolver = waiting.shift();
    if (resolver) resolver(line);
    else lines.push(line);
  });
  return {
    nextLine: () => (lines.length > 0 ? Promise.resolve(lines.shift()) : new Promise((resolve) => waiting.push(resolve))),
    async next() {
      return JSON.parse(await this.nextLine());
    }
  };
}

// In-process server on PassThrough streams.
function startServer({ root, env = {}, service } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const logs = [];
  const server = createMcpServer({
    service,
    serviceFactory: ({ actor }) => createSpecService({ root, clock: FIXED_CLOCK, actor }),
    input, output, env, log: (line) => logs.push(line)
  });
  const reader = lineReader(output);
  let nextId = 1;
  const client = {
    logs,
    send(message) {
      input.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`);
    },
    async request(method, params) {
      const id = nextId++;
      client.send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
      const reply = await reader.next();
      assert.equal(reply.id, id);
      return reply;
    },
    next: () => reader.next(),
    async initialize(name = "agent-a") {
      const reply = await client.request("initialize", {
        protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name, version: "1.0.0" }
      });
      client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return reply;
    },
    async call(name, args) {
      return (await client.request("tools/call", { name, arguments: args })).result;
    },
    async close() {
      input.end();
      await server.done;
    }
  };
  return client;
}

async function session(options) {
  const client = startServer(options);
  await client.initialize(options?.clientName);
  return client;
}

const requirementArgs = (extra = {}) => ({
  type: "requirement", title: "Officer list", statement: "Only branch managers count as authorized officers.",
  fields: { kind: "functional" }, ...extra
});

describe("protocol", () => {
  test("initialize returns protocol 2025-06-18 and tools capability", async () => {
    const client = startServer({ root: tmpdir() });
    const { result } = await client.initialize();
    assert.equal(result.protocolVersion, "2025-06-18");
    assert.equal(result.capabilities.tools.listChanged, false);
    assert.equal(result.serverInfo.name, "speccraft");
    assert.equal(typeof result.serverInfo.version, "string");
    assert.equal(typeof result.instructions, "string");
    assert.deepEqual(await client.request("ping"), { jsonrpc: "2.0", id: 2, result: {} });
    await client.close();
  });

  test("rejects requests before initialize", async () => {
    const client = startServer({ root: tmpdir() });
    assert.equal((await client.request("tools/list")).error.code, -32002);
    assert.equal((await client.request("tools/call", { name: "spec-project-get" })).error.code, -32002);
    assert.equal((await client.request("resources/list")).error.code, -32002);
    assert.deepEqual((await client.request("ping")).result, {});
    await client.close();
  });

  test("parse error, invalid request and batch", async () => {
    const client = startServer({ root: tmpdir() });
    client.send("{not json");
    assert.deepEqual(await client.next(), { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    client.send({ id: 1 });
    const invalid = await client.next();
    assert.equal(invalid.error.code, -32600);
    assert.equal(invalid.id, 1);
    client.send([{ jsonrpc: "2.0", id: 2, method: "ping" }]);
    const batch = await client.next();
    assert.equal(batch.error.code, -32600);
    assert.equal(batch.id, null);
    await client.close();
  });

  test("oversized line returns -32600 with PAYLOAD_TOO_LARGE and keeps reading", async () => {
    const client = startServer({ root: tmpdir() });
    client.send(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"${"x".repeat(1_000_001)}"}}`);
    const reply = await client.next();
    assert.equal(reply.error.code, -32600);
    assert.equal(reply.error.data.code, "PAYLOAD_TOO_LARGE");
    assert.equal(reply.id, null);
    assert.deepEqual((await client.request("ping")).result, {});
    await client.close();
  });

  test("unknown method after initialize is -32601 and notifications get no reply", async () => {
    const client = await session({ root: tmpdir() });
    client.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: {} });
    assert.equal((await client.request("resources/list")).error.code, -32601);
    await client.close();
  });

  test("tools/list matches the contract", async () => {
    const client = await session({ root: tmpdir() });
    const { tools } = (await client.request("tools/list")).result;
    assert.equal(tools.length, 19);
    for (const tool of tools) {
      assert.deepEqual(Object.keys(tool).sort(), ["annotations", "description", "inputSchema", "name", "title"]);
      assert.equal(tool.inputSchema.type, "object");
    }
    assert.equal(tools.some((tool) => /approve|apply/.test(tool.name)), false);
    await client.close();
  });

  test("unknown tool is -32602", async () => {
    const client = await session({ root: tmpdir() });
    assert.equal((await client.request("tools/call", { name: "spec-nope" })).error.code, -32602);
    assert.equal((await client.request("tools/call", {})).error.code, -32602);
    await client.close();
  });

  test("schema failure is a tool error", async () => {
    const client = await session({ root: tmpdir() });
    const result = await client.call("spec-requirement-get", {});
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, "VALIDATION_FAILED");
    assert.ok(result.structuredContent.error.details.errors.includes("/id: is required"));
    await client.close();
  });

  test("listToolNames returns the 19 kebab-case names", () => {
    const names = listToolNames();
    assert.equal(names.length, 19);
    for (const name of names) assert.match(name, /^spec-[a-z]+(-[a-z]+)*$/);
    assert.deepEqual(names, CONTRACT_ORDER);
  });

  test("agent id comes from SPECCRAFT_AGENT_ID, then the client name", () => {
    assert.equal(agentIdFor({ SPECCRAFT_AGENT_ID: "ci-bot" }, "agent-a"), "ci-bot");
    assert.equal(agentIdFor({}, "Claude Code"), "Claude-Code");
    assert.equal(agentIdFor({}, undefined), "unknown-agent");
    assert.equal(agentIdFor({}, "x".repeat(80)).length, 64);
  });

  test("unexpected error is INTERNAL without the message", async () => {
    const service = { getProject: async () => { throw new Error("boom secret"); } };
    const client = await session({ root: tmpdir(), service });
    const result = await client.call("spec-project-get", {});
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, { error: { code: "INTERNAL", message: "Internal error", details: {} } });
    assert.doesNotMatch(result.content[0].text, /boom/);
    assert.match(client.logs.join("\n"), /boom secret/);
    await client.close();
  });
});

describe("tools on the fixture", () => {
  test("reads approved requirement", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-requirement-get", { id: "REQ-0001" });
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.item.status, "approved");
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.doesNotMatch(result.content[0].text, /\n/);
    const search = await client.call("spec-search", { q: "membership" });
    assert.equal(search.isError, false);
    assert.ok(search.structuredContent.results.length > 0);
    await client.close();
  });

  test("missing requirement is a NOT_FOUND tool error", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-requirement-get", { id: "REQ-9999" });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, "NOT_FOUND");
    await client.close();
  });

  test("spec-item-get wraps links and change sets as item", async () => {
    const dir = await fixture();
    const client = await session({ root: dir });
    const link = await client.call("spec-item-get", { id: "LINK-0001" });
    assert.equal(link.isError, false);
    assert.equal(link.structuredContent.item.id, "LINK-0001");
    const item = await client.call("spec-item-get", { id: "REQ-0001" });
    assert.equal(item.structuredContent.item.id, "REQ-0001");
    await client.close();
  });

  test("agent proposal is proposed and inferred", async () => {
    const dir = await fixture();
    const client = await session({ root: dir });
    const result = await client.call("spec-item-propose", requirementArgs());
    assert.equal(result.isError, false, result.content[0].text);
    const { item } = result.structuredContent.result;
    assert.equal(item.status, "proposed");
    assert.equal(item.source, "inferred");
    assert.deepEqual(item.createdBy, { kind: "agent", id: "agent-a" });
    assert.ok((await readdir(join(dir, ".spec", "items", "requirement"))).includes(`${item.id}.json`));
    await client.close();
  });

  test("SPECCRAFT_AGENT_ID overrides clientInfo.name", async () => {
    const client = await session({ root: await fixture(), env: { SPECCRAFT_AGENT_ID: "ci-bot" } });
    const result = await client.call("spec-item-propose", requirementArgs());
    assert.equal(result.structuredContent.result.item.createdBy.id, "ci-bot");
    await client.close();
  });

  test("review without permission is denied", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-review-add", { target: "REQ-0001", verdict: "approve", comment: "Looks right" });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, "PERMISSION_DENIED");
    await client.close();
  });

  test("self review is forbidden", async () => {
    const dir = await fixture();
    await writeAgents(dir, { "agent-a": ["read", "propose", "review"] });
    const client = await session({ root: dir });
    const proposed = await client.call("spec-item-propose", requirementArgs());
    const id = proposed.structuredContent.result.item.id;
    const result = await client.call("spec-review-add", { target: id, verdict: "approve", comment: "Mine" });
    assert.equal(result.structuredContent.error.code, "SELF_REVIEW_FORBIDDEN");
    await client.close();
  });

  test("dry run writes nothing", async () => {
    const dir = await fixture();
    const folder = join(dir, ".spec", "items", "requirement");
    const before = (await readdir(folder)).length;
    const client = await session({ root: dir });
    const result = await client.call("spec-item-propose", requirementArgs({ dryRun: true }));
    assert.equal(result.isError, false);
    assert.ok(result.structuredContent.writes.length > 0);
    assert.equal(result.structuredContent.auditRecord, null);
    assert.equal((await readdir(folder)).length, before);
    await client.close();
  });

  test("stale expectedVersion is VERSION_CONFLICT", async () => {
    const client = await session({ root: await fixture() });
    const proposed = await client.call("spec-item-propose", requirementArgs());
    const id = proposed.structuredContent.result.item.id;
    const stale = await client.call("spec-item-update", { id, patch: { title: "New title" }, expectedVersion: 5 });
    assert.equal(stale.structuredContent.error.code, "VERSION_CONFLICT");
    const fresh = await client.call("spec-item-update", { id, patch: { title: "New title" }, expectedVersion: 1 });
    assert.equal(fresh.structuredContent.result.item.version, 2);
    await client.close();
  });

  test("spec-trace returns the trace", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-trace", { id: "REQ-0001", depth: 2 });
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(result.structuredContent.id, "REQ-0001");
    assert.equal(result.structuredContent.depth, 2);
    assert.ok(Array.isArray(result.structuredContent.nodes));
    await client.close();
  });

  test("spec-impact returns the report", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-impact", { id: "REQ-0001" });
    assert.equal(result.isError, false, result.content[0].text);
    assert.ok(Array.isArray(result.structuredContent.affected));
    const both = await client.call("spec-impact", { id: "REQ-0001", paths: ["src/membership.js"] });
    assert.equal(both.structuredContent.error.code, "VALIDATION_FAILED");
    await client.close();
  });

  test("spec-impact with changed gives VALIDATION_FAILED", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-impact", { changed: true });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, "VALIDATION_FAILED");
    assert.ok(result.structuredContent.error.details.errors.includes("/changed: is not allowed"));
    await client.close();
  });

  // Deferred from spec 015 T010 (D-34): spec 011 registered the context tool.
  test("spec-context-build returns the manifest", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-context-build", { target: "REQ-0001", budget: 2000 });
    assert.equal(result.isError, false, result.content[0].text);
    assert.equal(result.structuredContent.target, "REQ-0001");
    assert.ok(result.structuredContent.estimatedTokens <= 2000);
    await client.close();
  });

  test("spec-context-build with budget 100 gives VALIDATION_FAILED", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-context-build", { target: "REQ-0001", budget: 100 });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, "VALIDATION_FAILED");
    await client.close();
  });

  // Deferred from spec 014 T013 (D-34): spec 011 registered the sync tool.
  test("spec-sync-run returns the sync result", async () => {
    const client = await session({ root: await fixture() });
    const result = await client.call("spec-sync-run", { dryRun: true });
    assert.equal(result.isError, false, result.content[0].text);
    assert.ok(Array.isArray(result.structuredContent.result.requirements));
    assert.equal(result.structuredContent.auditRecord, null);
    await client.close();
  });

  test("uninitialized store returns STORE_NOT_INITIALIZED", async () => {
    const dir = await mkdtemp(join(tmpdir(), "speccraft-mcp-empty-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const client = await session({ root: dir });
    const result = await client.call("spec-project-get", {});
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, "STORE_NOT_INITIALIZED");
    await client.close();
  });
});

// Spawns `speccraft mcp`, sends the lines, closes stdin and returns stdout lines and stderr text.
function runMcpProcess(cwd, lines, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, "mcp"], {
      cwd, env: { ...process.env, SPECCRAFT_AGENT_ID: "", ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, lines: stdout.split("\n").filter(Boolean), stderr }));
    for (const line of lines) child.stdin.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
    child.stdin.end();
  });
}

const initializeAs = (name) => ({
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name, version: "1.0.0" } }
});

describe("speccraft mcp process", () => {
  test("two agents get byte-identical requirement JSON", async () => {
    const dir = await fixture();
    const texts = [];
    for (const name of ["agent-a", "agent-b"]) {
      const { code, lines } = await runMcpProcess(dir, [
        initializeAs(name),
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "spec-requirement-get", arguments: { id: "REQ-0001" } } }
      ]);
      assert.equal(code, 0);
      const reply = JSON.parse(lines[1]);
      assert.equal(reply.result.isError, false);
      texts.push(reply.result.content[0].text);
    }
    assert.equal(texts[0], texts[1]);
  });

  test("stdout carries only protocol messages", async () => {
    const dir = await fixture();
    const { code, lines } = await runMcpProcess(dir, [
      initializeAs("agent-a"),
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "spec-requirement-get", arguments: { id: 12 } } },
      "garbage"
    ]);
    assert.equal(code, 0);
    assert.equal(lines.length, 3);
    for (const line of lines) assert.equal(JSON.parse(line).jsonrpc, "2.0");
  });
});
