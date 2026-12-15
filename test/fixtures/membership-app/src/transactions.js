const ALLOWED_STATES = ["ACTIVE", "CLOSURE_REQUESTED", "CLOSED"];

export function createTransaction(member, amount) {
  if (!ALLOWED_STATES.includes(member.state)) throw new Error("Member cannot transact");
  if (amount <= 0) throw new Error("Amount must be positive");
  return { memberId: member.id, amount };
}
