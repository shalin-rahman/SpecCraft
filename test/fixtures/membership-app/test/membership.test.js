import test from "node:test";
import assert from "node:assert/strict";
import { closeMembership } from "../src/membership.js";

test("closes a membership with zero balance", () => {
  // Given an active member with zero balance
  const member = { id: "M1", state: "CLOSURE_REQUESTED", balance: 0 };
  // When the member is closed
  const closed = closeMembership(member);
  // Then the state is CLOSED
  assert.equal(closed.state, "CLOSED");
});
