# Feature Specification: Close membership

**Feature Branch**: `001-close-membership`

**Created**: 2026-11-27

**Status**: Draft

**Input**: User description: "Members can close their membership when nothing is owed"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Member closes membership (Priority: P1)

A member with nothing owed closes their membership from the account page.

**Why this priority**: Closing is the most requested account action.

**Independent Test**: Close a membership with a zero balance and check its state.

**Acceptance Scenarios**:

1. **Given** an active member with zero balance, **When** the member closes membership, **Then** the state becomes CLOSED
2. **Given** a member with a non-zero balance, **When** the member closes membership, **Then** the closure is refused

---

### Edge Cases

- What happens when the balance changes during closure?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST let a member close membership only when the outstanding balance is zero.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A member closes membership in under one minute.

## Assumptions

- Balances are up to date when the member closes.
