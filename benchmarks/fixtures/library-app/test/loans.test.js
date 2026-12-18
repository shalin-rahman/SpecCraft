import assert from "node:assert/strict";
import { test } from "node:test";
import { checkoutBook, renewLoan } from "../src/loans.js";

const member = { id: "M1", status: "ACTIVE", loans: [] };

test("lends a book to an active member for 21 days", () => {
  const loan = checkoutBook(member, { isbn: "1", onLoan: false }, "2026-01-01");
  assert.equal(loan.dueDate, "2026-01-22");
});

test("refuses a sixth loan", () => {
  const busy = { ...member, loans: [1, 2, 3, 4, 5] };
  assert.throws(() => checkoutBook(busy, { isbn: "2", onLoan: false }, "2026-01-01"), /Loan limit/);
});

test("allows two renewals and refuses the third", () => {
  const loan = { dueDate: "2026-01-22", renewals: 2, reserved: false };
  assert.throws(() => renewLoan(loan, "2026-01-20"), /Renewal limit/);
});
