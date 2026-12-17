// Store items, links and the code graph as one knowledge graph (specs/014-spec-vs-code, data-model.md "Spec graph").
// This is the single conversion; specs 015 and 016 import it instead of building their own.
import { createKnowledgeGraph } from "./knowledge-graph.js";
import { SpecError } from "./spec-errors.js";
import { parseId } from "./spec-schema.js";

export const CODE_PREFIX = "code:";

// Item type -> knowledge node type. `changeset` is not an item type and never becomes a node.
export const ITEM_NODE_TYPE = Object.freeze({
  requirement: "requirement",
  rule: "rule",
  workflow: "workflow",
  api: "api",
  decision: "decision",
  "test-spec": "test",
  evidence: "evidence",
  finding: "finding",
  entity: "entity",
  actor: "actor",
  "data-contract": "data-contract",
  clarification: "clarification"
});

// Item and link status -> knowledge review state (product scope §6.3).
const REVIEW_STATE = Object.freeze({
  draft: "candidate",
  proposed: "proposed",
  approved: "approved",
  deprecated: "deprecated",
  rejected: "rejected"
});

// Verification states that replace `approved` on a node (data-model "Verification cache").
const VERIFICATION_STATES = new Set(["verified", "stale", "conflicted"]);

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isItemRef = (value) => {
  const parsed = parseId(value);
  return Boolean(parsed) && parsed.prefix !== "LINK" && parsed.prefix !== "CS";
};
const edgeKey = (from, type, to) => `${from}\u0000${type}\u0000${to}`;

function codeNodeType(node) {
  if (node.type === "symbol") return ["class", "function", "method"].includes(node.kind) ? node.kind : "symbol";
  return node.type;
}

function codeNodeName(node) {
  if (node.type === "symbol") return node.name ?? node.id;
  if (node.type === "api") return `${node.method ?? ""} ${node.path ?? ""}`.trim() || node.id;
  if (node.type === "test") return node.name ?? node.id;
  return node.id;
}

function codeNodePath(node) {
  if (node.type === "file") return node.id;
  if (node.type === "module") return node.resolvedFile ?? null;
  return node.file ?? null;
}

// verification: optional map of item ID -> "verified" | "stale" | "conflicted" | "unverified" from the cache.
export function buildSpecGraph({
  items,
  links,
  codeGraph = null,
  includeStatuses = ["approved"],
  includeLinkStatuses = ["approved"],
  verification = {}
} = {}) {
  if (!Array.isArray(items) || !Array.isArray(links)) throw new TypeError("buildSpecGraph needs items and links arrays");
  const diagnostics = [];
  const nodes = new Map();
  const allItemIds = new Set(items.map((item) => item.id));
  const keptStatuses = new Set(includeStatuses);

  for (const item of items) {
    const type = ITEM_NODE_TYPE[item.type];
    if (!type || !keptStatuses.has(item.status)) continue;
    const state = verification[item.id];
    const reviewState = item.status === "approved" && VERIFICATION_STATES.has(state) ? state : REVIEW_STATE[item.status];
    nodes.set(item.id, {
      id: item.id,
      type,
      name: item.title,
      reviewState,
      confidence: item.confidence,
      version: item.version,
      metadata: { status: item.status, version: item.version, kind: "item" }
    });
  }

  const codeEdges = new Map();
  for (const node of codeGraph?.nodes ?? []) {
    const id = `${CODE_PREFIX}${node.id}`;
    nodes.set(id, {
      id,
      type: codeNodeType(node),
      name: codeNodeName(node),
      metadata: { kind: "code", path: codeNodePath(node), line: node.line ?? null, endLine: node.endLine ?? node.line ?? null }
    });
  }
  // The code graph can repeat an edge (two calls to the same function); the knowledge graph cannot.
  for (const edge of codeGraph?.edges ?? []) {
    const from = `${CODE_PREFIX}${edge.from}`;
    const to = `${CODE_PREFIX}${edge.to}`;
    if (!nodes.has(from) || !nodes.has(to)) continue;
    const key = edgeKey(from, edge.type, to);
    const existing = codeEdges.get(key);
    if (existing) {
      for (const entry of edge.evidence ?? []) if (!existing.evidence.includes(entry)) existing.evidence.push(entry);
      continue;
    }
    codeEdges.set(key, { from, to, type: edge.type, confidence: edge.confidence, evidence: [...(edge.evidence ?? [])], reviewState: "discovered" });
  }

  const keptLinkStatuses = new Set(includeLinkStatuses.filter((status) => status !== "rejected"));
  const linkEdges = new Map();
  for (const link of [...links].sort((a, b) => compareText(a.id, b.id))) {
    if (!keptLinkStatuses.has(link.status)) continue;
    let dropped = false;
    for (const end of [link.from, link.to]) {
      if (end.startsWith(CODE_PREFIX)) {
        if (!nodes.has(end)) {
          nodes.set(end, { id: end, type: "symbol", name: end.slice(CODE_PREFIX.length), metadata: { kind: "code", missing: true }, freshness: "stale" });
        }
        if (nodes.get(end).metadata?.missing) diagnostics.push({ code: "missing-code-endpoint", id: end, link: link.id });
      } else if (isItemRef(end)) {
        if (!allItemIds.has(end)) {
          throw new SpecError("STORE_CORRUPT", `${link.id} points at ${end}, which is not in the store`, { link: link.id, missing: end });
        }
        // The item exists but its status is filtered out, so the link has nothing to join.
        if (!nodes.has(end)) dropped = true;
      } else {
        dropped = true;
      }
    }
    if (dropped) continue;
    const key = edgeKey(link.from, link.type, link.to);
    const kept = linkEdges.get(key);
    if (kept) {
      diagnostics.push({ code: "duplicate-link", ids: [kept.id, link.id] });
      continue;
    }
    linkEdges.set(key, {
      id: link.id,
      from: link.from,
      to: link.to,
      type: link.type,
      confidence: link.confidence,
      reviewState: REVIEW_STATE[link.status],
      evidence: [...(link.evidence ?? [])]
    });
  }
  // A link that repeats a code-graph edge replaces it: the reviewed record carries more than the parser's guess.
  for (const key of linkEdges.keys()) codeEdges.delete(key);

  const graph = createKnowledgeGraph({
    nodes: [...nodes.values()],
    edges: [...codeEdges.values(), ...linkEdges.values()],
    revision: codeGraph?.revision ?? "0",
    // Every node and edge above was built for this graph alone.
    copyInputs: false
  });
  return { graph, diagnostics };
}
