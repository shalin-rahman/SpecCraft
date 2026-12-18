export const MEMBER_STATUSES = ["ACTIVE", "SUSPENDED"];
export const SUSPEND_FINE_CENTS = 500;

export function registerMember(data) {
  if (!data.email) throw new Error("Email is required");
  return { id: data.id, email: data.email, status: "ACTIVE", loans: [], fineCents: 0 };
}

export function suspendMember(member) {
  if (member.fineCents < SUSPEND_FINE_CENTS) throw new Error("Fine is below the suspension threshold");
  return { ...member, status: "SUSPENDED" };
}
