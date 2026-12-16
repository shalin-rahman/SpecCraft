// MCP server on stdio: JSON-RPC 2.0, newline-delimited, protocol 2025-06-18 (specs/011-mcp-http-adapters).
// It parses messages, picks the agent actor, calls one tool and maps the result or SpecError to the wire.
// stdout carries protocol messages only; everything else goes to `log` (stderr).
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { validateAgainstSchema } from "./json-schema-lite.js";
import { TOOLS, toolByName } from "./mcp-tools.js";
import { SpecError, isSpecError } from "./spec-errors.js";
import { stableStringifyCompact } from "./stable-json.js";

export const PROTOCOL_VERSION = "2025-06-18";
export const MAX_LINE_BYTES = 1_000_000;

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const INSTRUCTIONS = "Read approved requirements with spec-requirement-get and spec-search. Propose changes; a human approves them.";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const NOT_INITIALIZED = -32002;

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function listToolNames() {
  return TOOLS.map((tool) => tool.name);
}

// SPECCRAFT_AGENT_ID wins over the client name; the id is cut to 64 characters of [A-Za-z0-9._@-].
export function agentIdFor(env, clientName) {
  const raw = (typeof env?.SPECCRAFT_AGENT_ID === "string" && env.SPECCRAFT_AGENT_ID !== "" && env.SPECCRAFT_AGENT_ID) ||
    (typeof clientName === "string" && clientName !== "" && clientName) || "unknown-agent";
  return raw.slice(0, 64).replace(/[^A-Za-z0-9._@-]/g, "-");
}

function toolResult(value, isError) {
  return { content: [{ type: "text", text: stableStringifyCompact(value) }], structuredContent: value, isError };
}

function errorEnvelope(error) {
  return { error: { code: error.code, message: error.message, details: error.details ?? {} } };
}

export function createMcpServer({
  service: givenService, serviceFactory, input = process.stdin, output = process.stdout, env = process.env,
  log = (line) => process.stderr.write(`${line}\n`)
} = {}) {
  if (!givenService && typeof serviceFactory !== "function") throw new TypeError("createMcpServer needs service or serviceFactory");
  let initialized = false;
  let service = givenService ?? null;

  function send(message) {
    if (output.writableEnded) return;
    try {
      output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      log(`speccraft mcp: cannot write reply: ${error.message}`);
    }
  }

  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message, data) => send({ jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } });

  function initialize(params) {
    const clientName = isPlainObject(params?.clientInfo) ? params.clientInfo.name : undefined;
    const actor = { kind: "agent", id: agentIdFor(env, clientName) };
    if (!givenService) service = serviceFactory({ actor });
    initialized = true;
    return {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "speccraft", title: "SpecCraft", version: VERSION },
      instructions: INSTRUCTIONS
    };
  }

  async function callTool(id, params) {
    const tool = isPlainObject(params) ? toolByName(params.name) : undefined;
    if (!tool) {
      const name = isPlainObject(params) && typeof params.name === "string" ? params.name : "(missing)";
      return fail(id, INVALID_PARAMS, `Unknown tool: ${name}`);
    }
    const args = params.arguments ?? {};
    const errors = validateAgainstSchema(tool.inputSchema, args);
    if (errors.length > 0) {
      const error = new SpecError("VALIDATION_FAILED", `Invalid arguments for ${tool.name}`, { errors });
      return reply(id, toolResult(errorEnvelope(error), true));
    }
    try {
      return reply(id, toolResult(await tool.call(service, args), false));
    } catch (error) {
      if (isSpecError(error)) return reply(id, toolResult(errorEnvelope(error), true));
      log(`speccraft mcp: ${tool.name} failed: ${error?.stack ?? error}`);
      return reply(id, toolResult({ error: { code: "INTERNAL", message: "Internal error", details: {} } }, true));
    }
  }

  async function handle(message) {
    if (!isPlainObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      const id = isPlainObject(message) && (typeof message.id === "string" || typeof message.id === "number") ? message.id : null;
      return fail(id, INVALID_REQUEST, "Invalid Request");
    }
    const isRequest = Object.hasOwn(message, "id");
    const { id, method, params } = message;
    if (isRequest && !(typeof id === "string" || typeof id === "number")) return fail(null, INVALID_REQUEST, "Invalid Request");
    if (!isRequest) return; // Notifications (including notifications/initialized) get no reply.
    if (method === "initialize") return reply(id, initialize(params));
    if (method === "ping") return reply(id, {});
    if (!initialized) return fail(id, NOT_INITIALIZED, "Server not initialized");
    if (method === "tools/list") {
      return reply(id, { tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) });
    }
    if (method === "tools/call") return callTool(id, params);
    return fail(id, METHOD_NOT_FOUND, "Method not found");
  }

  function onLine(line) {
    if (line.trim() === "") return;
    if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
      return fail(null, INVALID_REQUEST, "Message too large", { code: "PAYLOAD_TOO_LARGE", limit: MAX_LINE_BYTES });
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return fail(null, PARSE_ERROR, "Parse error");
    }
    if (Array.isArray(message)) return fail(null, INVALID_REQUEST, "Batch requests are not supported");
    return handle(message);
  }

  // One message at a time, so replies keep request order.
  let chain = Promise.resolve();
  const reader = createInterface({ input, crlfDelay: Infinity });
  reader.on("line", (line) => {
    chain = chain.then(() => onLine(line)).catch((error) => log(`speccraft mcp: ${error?.stack ?? error}`));
  });
  const done = new Promise((resolve) => {
    reader.once("close", () => {
      chain.then(resolve);
    });
  });

  return {
    done,
    close() {
      reader.close();
      return done;
    }
  };
}
