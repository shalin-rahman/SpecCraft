export const MEMBER_STATES = ["ACTIVE", "CLOSURE_REQUESTED", "CLOSED"];

export function requestClosure(member) {
  if (member.state !== "ACTIVE") throw new Error("Only active members can request closure");
  return { ...member, state: "CLOSURE_REQUESTED" };
}

export function closeMembership(member) {
  if (member.balance !== 0) throw new Error("Outstanding balance must be zero");
  return { ...member, state: "CLOSED", closedAt: new Date().toISOString() };
}

export function reopenMembership(member) {
  if (member.state !== "CLOSED") throw new Error("Only closed members can be reopened");
  return { ...member, state: "ACTIVE", closedAt: null };
}
