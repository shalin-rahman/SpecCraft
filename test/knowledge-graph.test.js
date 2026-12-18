import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeTraceability,
  createKnowledgeGraph,
  createKnowledgeNode,
  transitionReviewState,
  traverseKnowledgeGraph
} from "../src/knowledge-graph.js";

test("validates typed graph nodes, relationships, and endpoints", () => {
  assert.throws(() => createKnowledgeNode({ id: "x", type: "mystery" }), /Unsupported knowledge node type/);
  assert.throws(() => createKnowledgeGraph({
    nodes: [{ id: "REQ-1", type: "requirement" }],
    edges: [{ from: "REQ-1", to: "missing", type: "implements" }]
  }), /missing endpoint/);
  assert.throws(() => createKnowledgeGraph({
    nodes: [{ id: "REQ-1", type: "requirement" }, { id: "CODE-1", type: "function" }],
    edges: [
      { from: "REQ-1", to: "CODE-1", type: "implements" },
      { from: "REQ-1", to: "CODE-1", type: "implements" }
    ]
  }), /Duplicate knowledge edge/);
});

test("accepts new item node types", () => {
  for (const type of ["entity", "actor", "data-contract", "clarification"]) {
    assert.equal(createKnowledgeNode({ id: `${type}-1`, type }).type, type);
  }
});

test("traverses deterministic paths and preserves relationship evidence", () => {
  const graph = createKnowledgeGraph({
    revision: "r1",
    nodes: [
      { id: "REQ-1", type: "requirement", reviewState: "canonical" },
      { id: "RULE-1", type: "rule", evidence: ["rules.md#1"] },
      { id: "CODE-1", type: "function", confidence: "high" },
      { id: "TEST-1", type: "test" }
    ],
    edges: [
      { from: "REQ-1", to: "RULE-1", type: "governed-by", evidence: ["spec.md#4"] },
      { from: "RULE-1", to: "CODE-1", type: "implemented-by" },
      { from: "CODE-1", to: "TEST-1", type: "verified-by", confidence: "high" }
    ]
  });

  const result = traverseKnowledgeGraph(graph, "REQ-1");
  const testPath = result.find((item) => item.id === "TEST-1");
  assert.deepEqual(testPath.path, ["REQ-1", "RULE-1", "CODE-1", "TEST-1"]);
  assert.deepEqual(testPath.relationships.map((edge) => edge.type), [
    "governed-by", "implemented-by", "verified-by"
  ]);
  assert.deepEqual(testPath.evidence, ["spec.md#4", "rules.md#1"]);
  assert.equal(traverseKnowledgeGraph(graph, "CODE-1", { direction: "incoming" })[0].id, "RULE-1");
});

test("expand false reports the node but does not walk past it", () => {
  const graph = createKnowledgeGraph({
    nodes: [
      { id: "REQ-1", type: "requirement" }, { id: "WF-1", type: "workflow" },
      { id: "REQ-2", type: "requirement" }, { id: "RULE-1", type: "rule" }
    ],
    edges: [
      { from: "REQ-1", to: "WF-1", type: "constrained-by" },
      { from: "REQ-2", to: "WF-1", type: "constrained-by" },
      { from: "REQ-1", to: "RULE-1", type: "governed-by" }
    ]
  });
  const notWorkflows = (node) => node.type !== "workflow";
  assert.deepEqual(traverseKnowledgeGraph(graph, "REQ-1").map((entry) => entry.id), ["RULE-1", "WF-1", "REQ-2"]);
  assert.deepEqual(traverseKnowledgeGraph(graph, "REQ-1", { expand: notWorkflows }).map((entry) => entry.id), ["RULE-1", "WF-1"]);
  // A start node is always walked, whatever the predicate says about its type.
  assert.deepEqual(traverseKnowledgeGraph(graph, "WF-1", { expand: notWorkflows }).map((entry) => entry.id).sort(), ["REQ-1", "REQ-2", "RULE-1"]);
});

test("reports implementation and verification coverage with evidence paths", () => {
  const graph = createKnowledgeGraph({
    revision: "r2",
    nodes: [
      { id: "REQ-1", type: "requirement" },
      { id: "CODE-1", type: "function" },
      { id: "TEST-1", type: "test" },
      { id: "REQ-2", type: "requirement" }
    ],
    edges: [
      { from: "REQ-1", to: "CODE-1", type: "implemented-by", evidence: ["src/a.js:1"] },
      { from: "CODE-1", to: "TEST-1", type: "verified-by", evidence: ["test/a.test.js:1"] }
    ]
  });
  const coverage = analyzeTraceability(graph);

  assert.equal(coverage.requirements[0].implemented, true);
  assert.equal(coverage.requirements[0].verified, true);
  assert.deepEqual(coverage.requirements[0].evidence, ["src/a.js:1", "test/a.test.js:1"]);
  assert.deepEqual(coverage.unimplemented, ["REQ-2"]);
  assert.deepEqual(coverage.unverified, ["REQ-2"]);
});

test("requires evidence and human approval before canonicalization", () => {
  const candidate = createKnowledgeNode({ id: "CAND-1", type: "requirement", reviewState: "candidate" });
  const inReview = transitionReviewState(candidate, "under_review", {
    actor: "reviewer-1",
    reason: "Inspecting source evidence"
  });
  const accepted = transitionReviewState(inReview, "accepted", {
    actor: "reviewer-1",
    reason: "Candidate is supported"
  });
  const proposed = transitionReviewState(accepted, "proposed", {
    actor: "reviewer-1",
    reason: "Submit for approval"
  });
  const approved = transitionReviewState(proposed, "approved", {
    actor: "product-owner",
    reason: "Approved after review",
    evidence: ["decision:42"]
  });

  assert.throws(() => transitionReviewState(approved, "canonical", {
    actor: "agent-1",
    actorType: "agent",
    reason: "Promote",
    evidence: ["decision:42"]
  }), /explicit human decision/);
  assert.throws(() => transitionReviewState(approved, "canonical", {
    actor: "product-owner",
    reason: "Promote"
  }), /requires evidence/);
  const canonical = transitionReviewState(approved, "canonical", {
    actor: "product-owner",
    reason: "Promote approved knowledge",
    evidence: ["decision:42"]
  });
  assert.equal(canonical.reviewState, "canonical");
  assert.equal(canonical.reviewHistory.length, 5);
  assert.throws(() => transitionReviewState(canonical, "candidate", {
    actor: "reviewer-1",
    reason: "Invalid backward transition"
  }), /Invalid review transition/);
});

test("keeps breadth-first ordering, cycle handling, and traversal bounds", () => {
  const graph = createKnowledgeGraph({
    nodes: [
      { id: "A", type: "requirement" }, { id: "B", type: "rule" },
      { id: "C", type: "rule" }, { id: "D", type: "test" }
    ],
    edges: [
      { from: "A", to: "C", type: "requires" },
      { from: "A", to: "B", type: "requires" },
      { from: "B", to: "A", type: "depends-on" },
      { from: "B", to: "D", type: "verified-by" },
      { from: "C", to: "D", type: "verified-by" }
    ]
  });
  assert.deepEqual(traverseKnowledgeGraph(graph, "A").map((item) => item.id), ["B", "C", "D"]);
  assert.deepEqual(traverseKnowledgeGraph(graph, "A", { direction: "outgoing", maxDepth: 1 }).map((item) => item.id), ["B", "C"]);
  assert.deepEqual(traverseKnowledgeGraph(graph, "D", { direction: "incoming", maxDepth: 1 }).map((item) => item.id), ["B", "C"]);
  assert.throws(() => traverseKnowledgeGraph(graph, "A", { maxNodes: 1 }), /exceeded maxNodes/);
});

test("preserves graph edge order when reciprocal links tie on neighbor and type", () => {
  const graph = createKnowledgeGraph({
    nodes: [{ id: "A", type: "rule" }, { id: "B", type: "rule" }],
    edges: [
      { from: "B", to: "A", type: "depends-on" },
      { from: "A", to: "B", type: "depends-on" }
    ]
  });
  const result = traverseKnowledgeGraph(graph, "B");
  assert.equal(result[0].relationships[0].traversal, "reverse");
});

// Spec 021: buildSpecGraph hands over objects it built for the graph alone and skips the deep copy.
test("copyInputs false gives the same graph without copying", () => {
  const input = () => ({
    nodes: [
      { id: "REQ-1", type: "requirement", reviewState: "approved", metadata: { status: "approved" } },
      { id: "code:a.js", type: "file", metadata: { kind: "code", path: "a.js" } }
    ],
    edges: [{ from: "REQ-1", to: "code:a.js", type: "implemented-by", confidence: 0.9, evidence: ["EVD-1"], reviewState: "approved" }],
    revision: "7"
  });
  const copied = createKnowledgeGraph(input());
  const owned = input();
  const taken = createKnowledgeGraph({ ...owned, copyInputs: false });
  assert.deepEqual(taken, copied);
  assert.equal(taken.nodes.find((node) => node.id === "REQ-1").metadata, owned.nodes[0].metadata);
});
