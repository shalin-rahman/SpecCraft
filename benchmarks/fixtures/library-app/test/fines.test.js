import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateFine } from "../src/fines.js";

test("charges 25 cents per late day", () => {
  assert.equal(calculateFine({ returnedAt: "2026-02-01", daysLate: 4 }), 100);
});

test("caps the fine at 10 euros", () => {
  assert.equal(calculateFine({ returnedAt: "2026-03-01", daysLate: 90 }), 1000);
});
