# Feature Specification: Member transactions

**Feature Branch**: `002-member-transactions`

**Created**: 2026-11-27

**Status**: Draft

**Input**: User description: "Record deposits and withdrawals for members"

## User Scenarios & Testing *(mandatory)*

<!--
  Example lines inside comments are not imported:
  - **FR-099**: System MUST ignore this line.
-->

### User Story 1 - Member records a transaction (Priority: P2)

A member records a deposit or a withdrawal against an active membership.

**Acceptance Scenarios**:

1. **Given** an active member, **When** the member deposits 50, **Then** the balance grows by 50
2. **Given** a closed member, **When** the member deposits 50, **Then** the transaction is refused

---

### Edge Cases

- How does the system handle a zero amount?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST record deposits and withdrawals for active members.
- **FR-002**: System MUST refuse transactions for closed members.
- **FR-003**: System MUST keep transaction history for [NEEDS CLARIFICATION: retention period] after closure.

### Key Entities

- **Transaction**: an amount, a direction and a date for one member.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Every transaction appears in the member's history within one second.
