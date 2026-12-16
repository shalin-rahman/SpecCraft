import test from "node:test";
import assert from "node:assert/strict";
import { TOOLS, toolByName } from "../src/mcp-tools.js";

const READ_TOOLS = ["spec-project-get", "spec-search", "spec-requirement-get", "spec-item-get", "spec-item-list", "spec-trace",
  "spec-impact", "spec-context-build", "spec-findings-list", "spec-changeset-get"];

// Records each service call as [method, ...args] and returns a fixed value.
function fakeService() {
  const calls = [];
  const service = new Proxy({}, {
    get: (target, method) => (...args) => {
      calls.push([method, ...args]);
      return Promise.resolve({ ok: true });
    }
  });
  return { service, calls };
}

test("defines exactly 19 tools with unique names", () => {
  const names = TOOLS.map((tool) => tool.name);
  assert.equal(names.length, 19);
  assert.equal(new Set(names).size, 19);
});

test("names use kebab-case and the spec- prefix", () => {
  for (const tool of TOOLS) assert.match(tool.name, /^spec-[a-z-]+$/);
});

test("toolByName returns undefined for an unknown name", () => {
  assert.equal(toolByName("spec-nope"), undefined);
  assert.equal(toolByName(undefined), undefined);
  assert.equal(toolByName("spec-search").name, "spec-search");
});

test("no tool approves or applies", () => {
  for (const tool of TOOLS) assert.doesNotMatch(tool.name, /approve|apply/);
});

test("read tools are read-only", () => {
  for (const tool of TOOLS) {
    assert.equal(tool.annotations.readOnlyHint, READ_TOOLS.includes(tool.name), tool.name);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, false);
  }
});

test("every schema forbids extra properties and every pattern compiles", () => {
  const patterns = [];
  const walk = (schema) => {
    if (typeof schema?.pattern === "string") patterns.push(schema.pattern);
    for (const child of Object.values(schema?.properties ?? {})) walk(child);
    if (schema?.items) walk(schema.items);
  };
  for (const tool of TOOLS) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    walk(tool.inputSchema);
  }
  for (const pattern of patterns) assert.doesNotThrow(() => new RegExp(pattern, "u"), pattern);
});

test("spec-item-propose forces source inferred", async () => {
  const { service, calls } = fakeService();
  await toolByName("spec-item-propose").call(service, {
    type: "requirement", title: "T", statement: "S", fields: { kind: "functional", source: "human", type: "rule" }, dryRun: true
  });
  const [[method, input, options]] = calls;
  assert.equal(method, "createItem");
  assert.equal(input.source, "inferred");
  assert.equal(input.confidence, 0.5);
  assert.equal(input.type, "requirement");
  assert.equal(input.kind, "functional");
  assert.deepEqual(options, { dryRun: true });
});

test("spec-review-add routes CS- targets to reviewChangeset", async () => {
  const { service, calls } = fakeService();
  const tool = toolByName("spec-review-add");
  await tool.call(service, { target: "CS-0001", verdict: "comment", comment: "c" });
  await tool.call(service, { target: "REQ-0001", verdict: "comment", comment: "c", idempotencyKey: "k1" });
  assert.deepEqual(calls.map(([method]) => method), ["reviewChangeset", "addReview"]);
  assert.deepEqual(calls[1][3], { idempotencyKey: "k1" });
});

test("spec-impact needs exactly one of id or paths", async () => {
  const { service, calls } = fakeService();
  const tool = toolByName("spec-impact");
  for (const args of [{ id: "REQ-0001", paths: ["a.js"] }, {}]) {
    assert.throws(() => tool.call(service, args), (error) => {
      assert.equal(error.code, "VALIDATION_FAILED");
      assert.deepEqual(error.details.fields, [{ path: "/", rule: "consistency", message: "Give exactly one of id or paths" }]);
      return true;
    });
  }
  await tool.call(service, { paths: ["a.js"] });
  assert.deepEqual(calls, [["impact", { paths: ["a.js"] }]]);
});

test("spec-evidence-add has no human-note kind", () => {
  assert.equal(toolByName("spec-evidence-add").inputSchema.properties.kind.enum.includes("human-note"), false);
});

test("spec-item-update passes expectedVersion with the mutation options", async () => {
  const { service, calls } = fakeService();
  await toolByName("spec-item-update").call(service, { id: "REQ-0001", patch: { title: "x" }, expectedVersion: 2, dryRun: false });
  assert.deepEqual(calls, [["updateItem", "REQ-0001", { title: "x" }, { expectedVersion: 2, dryRun: false }]]);
});
