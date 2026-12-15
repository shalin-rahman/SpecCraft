// Item lifecycle rules (product scope §6.4, specs/009-item-lifecycle plan). Pure: no I/O.
import { SpecError } from "./spec-errors.js";

export const ACTIONS = Object.freeze({
  propose: Object.freeze({ from: Object.freeze(["draft"]), to: "proposed" }),
  approve: Object.freeze({ from: Object.freeze(["proposed"]), to: "approved" }),
  reject: Object.freeze({ from: Object.freeze(["proposed"]), to: "rejected" }),
  deprecate: Object.freeze({ from: Object.freeze(["approved"]), to: "deprecated" }),
  rework: Object.freeze({ from: Object.freeze(["rejected"]), to: "draft" })
});
export const HUMAN_ONLY_ACTIONS = Object.freeze(["approve", "reject", "deprecate"]);
export const RATIONALE_ACTIONS = Object.freeze(["approve", "reject", "deprecate"]);
export const LINK_ACTIONS = Object.freeze({
  approve: Object.freeze({ from: Object.freeze(["proposed"]), to: "approved" }),
  reject: Object.freeze({ from: Object.freeze(["proposed"]), to: "rejected" })
});

const VERIFICATION_STATES = ["verified", "stale", "conflicted"];
const GRAPH_STATE = { draft: "candidate", proposed: "proposed", deprecated: "deprecated", rejected: "rejected" };

export function canTransition(status, action) {
  return Object.hasOwn(ACTIONS, action) && ACTIONS[action].from.includes(status);
}

export function initialStatus({ source, actor }) {
  return actor?.kind === "human" && source === "human" ? "draft" : "proposed";
}

export function isBlank(value) {
  return typeof value !== "string" || value.trim().length === 0;
}

export function applyTransition(item, { action, actor, rationale, at }) {
  if (!Object.hasOwn(ACTIONS, action)) {
    throw new SpecError("VALIDATION_FAILED", `Unknown action ${action}`, {
      fields: [{ path: "action", rule: "enum", message: `must be one of: ${Object.keys(ACTIONS).join(", ")}` }]
    });
  }
  if (HUMAN_ONLY_ACTIONS.includes(action) && actor?.kind !== "human") {
    throw new SpecError("HUMAN_APPROVAL_REQUIRED", `${action} needs a human actor`, { id: item.id, action });
  }
  if (!canTransition(item.status, action)) {
    throw new SpecError("INVALID_TRANSITION", `Cannot ${action} ${item.id} from ${item.status}`, {
      id: item.id, status: item.status, action
    });
  }
  if (RATIONALE_ACTIONS.includes(action) && isBlank(rationale)) {
    throw new SpecError("RATIONALE_REQUIRED", `${action} needs a rationale`, { id: item.id, action });
  }
  const who = { id: actor.id, kind: actor.kind };
  const next = structuredClone(item);
  next.status = ACTIONS[action].to;
  next.updatedAt = at;
  next.updatedBy = who;
  next.history = [...(next.history ?? []), { action, actor: who, at, version: item.version + 1, changeset: null }];
  if (action === "approve" || action === "reject") {
    next.reviews = [...(next.reviews ?? []), { reviewer: who, verdict: action, comment: rationale, at, advisory: false }];
  }
  return next;
}

export function toGraphReviewState(status, { verification } = {}) {
  if (status === "approved") {
    if (verification === undefined || verification === null) return "approved";
    if (!VERIFICATION_STATES.includes(verification)) throw new TypeError(`Unknown verification state: ${verification}`);
    return verification;
  }
  if (!Object.hasOwn(GRAPH_STATE, status)) throw new TypeError(`Unknown item status: ${status}`);
  return GRAPH_STATE[status];
}
