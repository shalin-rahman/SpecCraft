export function reserveBook(member, book) {
  if (!book.onLoan) throw new Error("Only books on loan can be reserved");
  if (book.reservedBy) throw new Error("Book is already reserved");
  return { ...book, reservedBy: member.id };
}

export function cancelReservation(book, member) {
  if (book.reservedBy !== member.id) throw new Error("Reservation belongs to another member");
  return { ...book, reservedBy: null };
}
