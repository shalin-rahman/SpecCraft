import { closeMembership, reopenMembership } from "./membership.js";
import { createTransaction } from "./transactions.js";

export const routes = [
  { method: "POST", path: "/members/:id/close", handler: closeMembership },
  { method: "POST", path: "/members/:id/reopen", handler: reopenMembership },
  { method: "POST", path: "/members/:id/transactions", handler: createTransaction }
];
