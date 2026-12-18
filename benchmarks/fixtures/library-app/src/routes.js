import { payFine } from "./fines.js";
import { checkoutBook, renewLoan, returnBook } from "./loans.js";
import { registerMember } from "./members.js";

export function registerRoutes(app, db) {
  app.post("/loans", (req, res) => res.json(checkoutBook(db.member(req.body.memberId), db.book(req.body.isbn), req.body.today)));
  app.post("/loans/:id/renew", (req, res) => res.json(renewLoan(db.loan(req.params.id), req.body.today)));
  app.post("/loans/:id/return", (req, res) => res.json(returnBook(db.loan(req.params.id), req.body.today)));
  app.post("/members", (req, res) => res.json(registerMember(req.body)));
  app.post("/members/:id/fines/payments", (req, res) => res.json(payFine(db.member(req.params.id), req.body.amountCents)));
}
