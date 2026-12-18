// Impact analysis and trace (specs/016-impact-incremental-sync, data-model.md "Traversal", "Impact report" and
// "Trace result"). Pure functions over a context the service builds; nothing here reads or writes files.
// Paths are found by graph traversal over reviewed and proposed links plus parser edges: they show possible
// effects for a person to check, not proof that a change breaks anything.
import { isTestFile } from "./code-graph.js";
import { traverseKnowledgeGraph } from "./knowledge-graph.js";
import { CODE_PREFIX, buildSpecGraph } from "./spec-graph.js";

export const IMPACT_DEPTH = 4;
export const TRAVERSAL_MAX_NODES = 5000;
export const TRACE_DEFAULT_DEPTH = 3;
export const TRACE_MAX_DEPTH = 8;
const GRAPH_STATUSES = ["approved", "proposed"];
// Changesets that can still change the store (spec 009 has no in-review status; tasks.md A2).
const OPEN_CHANGESET_STATUSES = new Set(["open"]);
// Impact reports these nodes but does not walk past them, unless they are a start node (spec 023, D-39):
// a hub item joins every item that shares it, a code file joins all of its symbols, and `calls` and
// `imports` edges join unrelated code. An `imports` edge that touches a start node is walked: one level of importers.
export const HUB_ITEM_TYPES = Object.freeze(["workflow", "actor", "entity"]);
const UNWALKED_EDGE_TYPES = new Set(["calls", "imports"]);

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const edgeKey = (from, type, to) => `${from}\u0000${type}\u0000${to}`;
const isCodeRef = (id) => id.startsWith(CODE_PREFIX);
// `code:src/a.js` and `code:src/a.js#fn` both name the file `src/a.js`.
const codeRefPath = (id) => id.slice(CODE_PREFIX.length).split("#")[0];

// The graph impact and trace walk. `extraStatuses` lets a deprecated, rejected or draft start item join the graph.
// `codeGraph: null` (trace) keeps code nodes only as link endpoints.
export function createImpactContext({ items, links, changesets = [], codeGraph = null, extraStatuses = [] }) {
  const statuses = [...new Set([...GRAPH_STATUSES, ...extraStatuses])];
  const { graph, diagnostics } = buildSpecGraph({
    items, links, codeGraph, includeStatuses: statuses, includeLinkStatuses: GRAPH_STATUSES
  });
  // Mirrors buildSpecGraph: links sorted by ID, the first of two duplicates wins.
  const linkEdges = new Map();
  for (const link of [...links].sort((a, b) => compareText(a.id, b.id))) {
    if (!GRAPH_STATUSES.includes(link.status)) continue;
    const key = edgeKey(link.from, link.type, link.to);
    if (!linkEdges.has(key)) linkEdges.set(key, { id: link.id, status: link.status });
  }
  return {
    graph,
    diagnostics,
    linkEdges,
    nodesById: new Map(graph.nodes.map((node) => [node.id, node])),
    itemsById: new Map(items.map((item) => [item.id, item])),
    links,
    changesets,
    codeGraph
  };
}

// Runs the traversal; past TRAVERSAL_MAX_NODES it retries with depth - 1 down to 1 and reports the depth used.
export function impactExpand(ctx, starts = []) {
  const startSet = new Set(starts);
  return (node, { edge }) => {
    if (edge.type === "imports" && (startSet.has(edge.from) || startSet.has(edge.to))) return true;
    if (UNWALKED_EDGE_TYPES.has(edge.type)) return false;
    if (node.metadata?.kind === "item") return !HUB_ITEM_TYPES.includes(ctx.itemsById.get(node.id)?.type ?? node.type);
    // A file that a stored link names stands for its whole content; a file reached from one of its symbols does not.
    if (node.type === "file") return ctx.linkEdges.has(edgeKey(edge.from, edge.type, edge.to));
    return true;
  };
}

function traverseWithRetry(graph, start, depth, expand) {
  for (let current = depth; current >= 1; current -= 1) {
    try {
      const results = traverseKnowledgeGraph(graph, start, { direction: "both", maxDepth: current, maxNodes: TRAVERSAL_MAX_NODES, expand });
      return { results, truncatedDepth: current === depth ? null : current };
    } catch (error) {
      if (!(error instanceof RangeError) || current === 1) throw error;
    }
  }
  return { results: [], truncatedDepth: 0 };
}

function toSteps(ctx, relationships) {
  return relationships.map(({ from, type, to }) => {
    const link = ctx.linkEdges.get(edgeKey(from, type, to));
    return link ? { from, type, to, link: link.id, status: link.status } : { from, type, to };
  });
}

const linkIdsOf = (steps) => steps.filter((step) => step.link).map((step) => step.link);
const pathKey = (steps) => steps.map((step) => `${step.link ?? ""}\u0001${step.from}\u0001${step.type}\u0001${step.to}`).join("\u0002");

// Keeps one entry per node: the shortest path, ties broken by the link IDs on the path, then by the path itself.
export function mergeTraversals(results) {
  const merged = new Map();
  for (const entry of results) {
    const kept = merged.get(entry.id);
    if (!kept) {
      merged.set(entry.id, entry);
      continue;
    }
    const byLength = entry.steps.length - kept.steps.length;
    const byLinks = compareText(linkIdsOf(entry.steps).join(","), linkIdsOf(kept.steps).join(","));
    if (byLength < 0 || (byLength === 0 && (byLinks < 0 || (byLinks === 0 && compareText(pathKey(entry.steps), pathKey(kept.steps)) < 0)))) {
      merged.set(entry.id, entry);
    }
  }
  return merged;
}

function walkFrom(ctx, starts, depth, expand) {
  const startSet = new Set(starts);
  const found = [];
  let truncatedDepth = null;
  for (const start of starts) {
    const run = traverseWithRetry(ctx.graph, start, depth, expand);
    if (run.truncatedDepth !== null) truncatedDepth = Math.min(truncatedDepth ?? depth, run.truncatedDepth);
    for (const result of run.results) {
      if (startSet.has(result.id)) continue;
      found.push({ id: result.id, node: result.node, steps: toSteps(ctx, result.relationships) });
    }
  }
  return { merged: mergeTraversals(found), truncatedDepth };
}

// Start nodes for changed paths (FR-004): each changed file's node and its symbols, plus every link endpoint that
// names the file. A removed file has no nodes of its own, so only link endpoints start there.
// `drift` is { added, changed, removed } of repository-relative paths.
export function startNodesForPaths(codeGraph, drift, links) {
  const wanted = new Set([...(drift.added ?? []), ...(drift.changed ?? []), ...(drift.removed ?? [])]);
  const starts = new Set();
  for (const node of codeGraph?.nodes ?? []) {
    if (node.type === "file" && wanted.has(node.id)) starts.add(`${CODE_PREFIX}${node.id}`);
    else if ((node.type === "symbol" || node.type === "test" || node.type === "api") && wanted.has(node.file)) starts.add(`${CODE_PREFIX}${node.id}`);
  }
  for (const link of links) {
    if (!GRAPH_STATUSES.includes(link.status)) continue;
    for (const end of [link.from, link.to]) if (isCodeRef(end) && wanted.has(codeRefPath(end))) starts.add(end);
  }
  return [...starts].sort(compareText);
}

function changesetTargets(changeset) {
  const targets = new Set();
  for (const op of changeset.operations ?? []) {
    if (typeof op.target === "string") targets.add(op.target);
    for (const end of [op.link?.from, op.link?.to]) if (typeof end === "string") targets.add(end);
  }
  return targets;
}

function isTestNode(node) {
  if (node.metadata?.kind === "item") return node.type === "test";
  if (node.type === "test") return true;
  return node.type === "file" && isTestFile(node.id.slice(CODE_PREFIX.length));
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function reasonFor(entry, severity, startIsCode) {
  const last = entry.steps.at(-1);
  if (severity === "direct" && startIsCode) return `${last.type} link to changed code`;
  return `${last.from} ${last.type} ${last.to}`;
}

// Turns merged traversal entries into the report of data-model.md "Impact report".
export function buildImpactReport({ source, merged, ctx, starts, changedCode = [], truncatedDepth = null, storeRevision, codeRevision }) {
  const startIsCode = source.kind !== "id" || isCodeRef(source.id);
  const affected = [];
  const tests = [];
  const linkIds = new Set();
  for (const entry of merged.values()) {
    const node = entry.node;
    if (isTestNode(node)) {
      const last = entry.steps.at(-1);
      tests.push({ id: entry.id, via: last.link ?? last.type, distance: entry.steps.length });
    }
    if (node.metadata?.kind !== "item") continue;
    const item = ctx.itemsById.get(entry.id);
    const severity = entry.steps.length === 1 ? "direct" : "indirect";
    const linkStatus = entry.steps.every((step) => !step.link || step.status === "approved") ? "approved" : "proposed";
    affected.push({
      id: entry.id, kind: "item", type: item?.type ?? node.type, status: item?.status ?? node.metadata?.status ?? null,
      linkStatus, distance: entry.steps.length, severity, path: entry.steps, reason: reasonFor(entry, severity, startIsCode)
    });
  }
  affected.sort((a, b) => a.distance - b.distance || compareText(a.id, b.id));
  tests.sort((a, b) => compareText(a.id, b.id));

  // Every link that joins two reached nodes, not only those on a kept shortest path (data-model "Impact report").
  const reached = new Set([...starts, ...merged.keys()]);
  for (const link of ctx.links) {
    if (ctx.linkEdges.get(edgeKey(link.from, link.type, link.to))?.id === link.id && reached.has(link.from) && reached.has(link.to)) {
      linkIds.add(link.id);
    }
  }

  const touched = new Set([...affected.map((entry) => entry.id), ...starts.filter((id) => !isCodeRef(id))]);
  const changesets = ctx.changesets
    .filter((changeset) => OPEN_CHANGESET_STATUSES.has(changeset.status))
    .map((changeset) => ({ changeset, targets: [...changesetTargets(changeset)].filter((id) => touched.has(id)).sort(compareText) }))
    .filter((entry) => entry.targets.length > 0)
    .map(({ changeset, targets }) => ({ id: changeset.id, title: changeset.title, status: changeset.status, targets }))
    .sort((a, b) => compareText(a.id, b.id));

  const direct = affected.filter((entry) => entry.severity === "direct").length;
  const summary = {
    items: affected.length,
    direct,
    indirect: affected.length - direct,
    links: linkIds.size,
    tests: tests.length,
    changesets: changesets.length,
    proposedOnly: affected.filter((entry) => entry.linkStatus === "proposed").length
  };
  return {
    schemaVersion: 1,
    source,
    storeRevision,
    codeRevision,
    truncatedDepth,
    changedCode,
    affected,
    links: [...linkIds].sort(compareText),
    tests,
    changesets,
    summary,
    message: `${plural(summary.items, "item")} affected (${direct} direct), ${plural(summary.tests, "test")}, ` +
      `${plural(summary.changesets, "open changeset")}.`
  };
}

// Impact from one item or code node (`{ id }` input). The caller has checked that `id` exists.
export function impactFromItem(ctx, id, { storeRevision = null, codeRevision = null } = {}) {
  const { merged, truncatedDepth } = walkFrom(ctx, [id], IMPACT_DEPTH, impactExpand(ctx));
  const item = ctx.itemsById.get(id);
  const source = { kind: "id", id, computedFrom: "input", ...(item ? { status: item.status } : {}) };
  return buildImpactReport({ source, merged, ctx, starts: [id], changedCode: [], truncatedDepth, storeRevision, codeRevision });
}

// Impact from changed paths. `changes` is [{ path, change }] with change added | changed | removed.
export function impactFromPaths(ctx, changes, { computedFrom = "input", kind = "paths", storeRevision = null, codeRevision = null } = {}) {
  const sorted = [...changes].sort((a, b) => compareText(a.path, b.path));
  const drift = { added: [], changed: [], removed: [] };
  for (const entry of sorted) drift[entry.change].push(entry.path);
  const starts = startNodesForPaths(ctx.codeGraph, drift, ctx.links).filter((id) => ctx.nodesById.has(id));
  const changedCode = sorted.map(({ path, change }) => ({
    path,
    change,
    symbols: (ctx.codeGraph?.nodes ?? [])
      .filter((node) => node.type === "symbol" && node.file === path)
      .map((node) => `${CODE_PREFIX}${node.id}`)
      .sort(compareText)
  }));
  const { merged, truncatedDepth } = walkFrom(ctx, starts, IMPACT_DEPTH, impactExpand(ctx, starts));
  const source = { kind, paths: sorted.map((entry) => entry.path), computedFrom };
  return buildImpactReport({ source, merged, ctx, starts, changedCode, truncatedDepth, storeRevision, codeRevision });
}

// Trace from one node over links only (ctx built with codeGraph null). The caller checks `id` and `depth`.
// Without the code graph a code endpoint is only a name, so its type is "code", not file or symbol.
export function trace(ctx, id, { depth = TRACE_DEFAULT_DEPTH } = {}) {
  const { merged, truncatedDepth } = walkFrom(ctx, [id], depth);
  const nodes = [...merged.values()].map((entry) => {
    const item = ctx.itemsById.get(entry.id);
    return {
      id: entry.id,
      type: item?.type ?? (isCodeRef(entry.id) ? "code" : entry.node.type),
      status: item?.status ?? null,
      distance: entry.steps.length,
      path: entry.steps
    };
  }).sort((a, b) => a.distance - b.distance || compareText(a.id, b.id));
  return { schemaVersion: 1, id, depth, truncatedDepth, nodes };
}
