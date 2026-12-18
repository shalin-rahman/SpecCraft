import { addDays, daysBetween } from "./dates.js";

export const LOAN_LIMIT = 5;
export const LOAN_DAYS = 21;
export const MAX_RENEWALS = 2;

export function checkoutBook(member, book, today) {
  if (member.status !== "ACTIVE") throw new Error("Only active members can borrow");
  if (member.loans.length >= LOAN_LIMIT) throw new Error("Loan limit reached");
  if (book.onLoan) throw new Error("Book is already on loan");
  return { memberId: member.id, isbn: book.isbn, dueDate: addDays(today, LOAN_DAYS), renewals: 0, returnedAt: null };
}

export function renewLoan(loan, today) {
  if (loan.renewals >= MAX_RENEWALS) throw new Error("Renewal limit reached");
  if (loan.reserved) throw new Error("A reserved book cannot be renewed");
  return { ...loan, dueDate: addDays(today, LOAN_DAYS), renewals: loan.renewals + 1 };
}

export function returnBook(loan, today) {
  if (loan.returnedAt) throw new Error("Loan already returned");
  return { ...loan, returnedAt: today, daysLate: Math.max(0, daysBetween(loan.dueDate, today)) };
}
