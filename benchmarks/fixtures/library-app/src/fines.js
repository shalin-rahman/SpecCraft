export const DAILY_FINE_CENTS = 25;
export const MAX_FINE_CENTS = 1000;

export function calculateFine(loan) {
  if (!loan.returnedAt) return 0;
  return Math.min(loan.daysLate * DAILY_FINE_CENTS, MAX_FINE_CENTS);
}

export function payFine(member, amountCents) {
  if (amountCents <= 0) throw new Error("Payment must be positive");
  if (amountCents > member.fineCents) throw new Error("Payment exceeds the fine");
  return { ...member, fineCents: member.fineCents - amountCents };
}
