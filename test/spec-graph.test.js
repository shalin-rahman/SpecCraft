// Spec 014 T004: store items, links and the code graph as one knowledge graph.
import test from "node:test";
import assert from "node:assert/strict";
import { buildSpecGraph } from "../src/spec-graph.js";
import { createSpecStore } from "../src/spec-store.js";
import { BabelEvidenceProvider } from "../src/evidence-provider.js";
import { FIXED_CLOCK, FIXTURE_ROOT } from "./helpers/spec-fixture.js";

const T = "2026-11-27T10:00:00.000Z";
const owner = { id: "o", kind: "human" };

function item(id, type, status = "approved", extra = {}) {
  return { id, type, status, title: `${id} title`, statement: "s", source: "human", confidence: 1, version: 2, ...extra };
}

function link(id, from, type, to, status = "approved") {
  return { id, from, type, to, status, source: "human", confidence: 1, evidence: [], rationale: "r", version: 1,
    createdAt: T, createdBy: owner, updatedAt: T, updatedBy: owner };
}

const codeGraph = {
  revision: "abc",
  nodes: [
    { id: "src/a.js", type: "file", isTestFile: false },
    { id: "src/a.js#run", type: "symbol", kind: "function", name: "run", file: "src/a.js", line: 1, endLine: 3 },
    { id: "src/a.js#Box", type: "symbol", kind: "class", name: "Box", file: "src/a.js", line: 5, endLine: 9 },
    { id: "src/a.js#Box.open", type: "symbol", kind: "method", name: "Box.open", file: "src/a.js", line: 6, endLine: 8 }
  ],
  edges: [
    { from: "src/a.js", to: "src/a.js#run", type: "defines", evidence: ["src/a.js:1"], confidence: "high" },
    { from: "src/a.js#Box.open", to: "src/a.js#run", type: "calls", evidence: ["src/a.js:7"], confidence: "low" },
    { from: "src/a.js#Box.open", to: "src/a.js#run", type: "calls", evidence: ["src/a.js:8"], confidence: "low" }
  ]
};

const nodeOf = (graph, id) => graph.nodes.find((node) => node.id === id);

test("maps item types to node types", () => {
  const items = [
    item("REQ-0001", "requirement"), item("TEST-0001", "test-spec"), item("ENT-0001", "entity"),
    item("ACT-0001", "actor"), item("DATA-0001", "data-contract"), item("CLAR-0001", "clarification"),
    item("EVD-0001", "evidence"), item("ADR-0001", "decision")
  ];
  const { graph } = buildSpecGraph({ items, links: [] });
  assert.deepEqual(Object.fromEntries(graph.nodes.map((node) => [node.id, node.type])), {
    "ACT-0001": "actor", "ADR-0001": "decision", "CLAR-0001": "clarification", "DATA-0001": "data-contract",
    "ENT-0001": "entity", "EVD-0001": "evidence", "REQ-0001": "requirement", "TEST-0001": "test"
  });
  const requirement = nodeOf(graph, "REQ-0001");
  assert.equal(requirement.name, "REQ-0001 title");
  assert.equal(requirement.reviewState, "approved");
  assert.deepEqual(requirement.metadata, { status: "approved", version: 2, kind: "item" });
});

test("verification state replaces approved", () => {
  const { graph } = buildSpecGraph({ items: [item("REQ-0001", "requirement")], links: [], verification: { "REQ-0001": "conflicted" } });
  assert.equal(nodeOf(graph, "REQ-0001").reviewState, "conflicted");
});

test("prefixes code nodes and copies code edges", () => {
  const { graph } = buildSpecGraph({ items: [], links: [], codeGraph });
  assert.equal(graph.revision, "abc");
  assert.deepEqual(nodeOf(graph, "code:src/a.js#Box.open").metadata, { kind: "code", path: "src/a.js", line: 6, endLine: 8 });
  assert.equal(nodeOf(graph, "code:src/a.js#Box.open").type, "method");
  assert.equal(nodeOf(graph, "code:src/a.js#Box").type, "class");
  assert.equal(nodeOf(graph, "code:src/a.js").type, "file");
  const calls = graph.edges.filter((edge) => edge.type === "calls");
  assert.equal(calls.length, 1, "repeated code edges are merged");
  assert.deepEqual(calls[0].evidence, ["src/a.js:7", "src/a.js:8"]);
  assert.ok(graph.edges.some((edge) => edge.from === "code:src/a.js" && edge.to === "code:src/a.js#run" && edge.type === "defines"));
});

test("drops rejected links", () => {
  const items = [item("REQ-0001", "requirement"), item("RULE-0001", "rule")];
  const links = [link("LINK-0001", "REQ-0001", "governed-by", "RULE-0001", "rejected")];
  const { graph } = buildSpecGraph({ items, links, includeLinkStatuses: ["approved", "proposed", "rejected"] });
  assert.equal(graph.edges.length, 0);
});

test("keeps lowest LINK id on duplicate and reports it", () => {
  const items = [item("REQ-0001", "requirement"), item("RULE-0001", "rule")];
  const links = [
    link("LINK-0009", "REQ-0001", "governed-by", "RULE-0001"),
    link("LINK-0002", "REQ-0001", "governed-by", "RULE-0001")
  ];
  const { graph, diagnostics } = buildSpecGraph({ items, links });
  assert.deepEqual(graph.edges.map((edge) => edge.id), ["LINK-0002"]);
  assert.deepEqual(diagnostics, [{ code: "duplicate-link", ids: ["LINK-0002", "LINK-0009"] }]);
});

test("adds stale placeholder for missing code endpoint", () => {
  const items = [item("REQ-0001", "requirement")];
  const links = [link("LINK-0001", "REQ-0001", "implemented-in", "code:src/gone.js#run")];
  const { graph, diagnostics } = buildSpecGraph({ items, links, codeGraph });
  const placeholder = nodeOf(graph, "code:src/gone.js#run");
  assert.equal(placeholder.type, "symbol");
  assert.equal(placeholder.freshness, "stale");
  assert.equal(placeholder.metadata.missing, true);
  assert.deepEqual(diagnostics, [{ code: "missing-code-endpoint", id: "code:src/gone.js#run", link: "LINK-0001" }]);
  assert.ok(graph.edges.some((edge) => edge.id === "LINK-0001"));
});

test("throws STORE_CORRUPT on missing item endpoint", () => {
  const links = [link("LINK-0001", "REQ-0001", "governed-by", "RULE-0042")];
  assert.throws(() => buildSpecGraph({ items: [item("REQ-0001", "requirement")], links }), (error) =>
    error.code === "STORE_CORRUPT" && error.details.link === "LINK-0001" && error.details.missing === "RULE-0042");
});

test("filters by includeStatuses and includeLinkStatuses", () => {
  const items = [item("REQ-0001", "requirement"), item("REQ-0002", "requirement", "proposed"), item("RULE-0001", "rule")];
  const links = [
    link("LINK-0001", "REQ-0001", "governed-by", "RULE-0001"),
    link("LINK-0002", "REQ-0002", "governed-by", "RULE-0001"),
    link("LINK-0003", "REQ-0001", "depends-on", "RULE-0001", "proposed")
  ];
  const narrow = buildSpecGraph({ items, links }).graph;
  assert.deepEqual(narrow.nodes.map((node) => node.id), ["REQ-0001", "RULE-0001"]);
  assert.deepEqual(narrow.edges.map((edge) => edge.id), ["LINK-0001"]);
  const wide = buildSpecGraph({ items, links, includeStatuses: ["approved", "proposed"], includeLinkStatuses: ["approved", "proposed"] }).graph;
  assert.deepEqual(wide.nodes.map((node) => node.id), ["REQ-0001", "REQ-0002", "RULE-0001"]);
  assert.deepEqual(wide.edges.map((edge) => edge.id).sort(), ["LINK-0001", "LINK-0002", "LINK-0003"]);
  assert.equal(wide.edges.find((edge) => edge.id === "LINK-0003").reviewState, "proposed");
});

test("fixture builds with its code graph", async () => {
  const store = createSpecStore({ root: FIXTURE_ROOT, clock: FIXED_CLOCK });
  const facts = await new BabelEvidenceProvider({ root: FIXTURE_ROOT }).scan();
  const { graph, diagnostics } = buildSpecGraph({
    items: await store.listItems(), links: await store.listLinks(), codeGraph: facts.codeGraph,
    includeLinkStatuses: ["approved", "proposed"]
  });
  assert.deepEqual(diagnostics, []);
  const edge = graph.edges.find((entry) => entry.id === "LINK-0004");
  assert.deepEqual([edge.from, edge.to], ["REQ-0001", "code:src/membership.js#closeMembership"]);
  assert.ok(nodeOf(graph, "code:test/membership.test.js"));
});
