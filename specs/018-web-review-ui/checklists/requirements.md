# Specification Quality Checklist: Web review UI

**Purpose**: Check that the review UI is specified well enough to build without exploring the code.
**Created**: 2026-11-27
**Feature**: [spec.md](../spec.md)

## Content and Readiness

- [x] Every story has an independent test and Given/When/Then scenarios.
- [x] Routes, views, module interfaces and storage keys are exact.
- [x] Every HTTP call the UI makes is listed with request and response.
- [x] Static serving rules, path checks, headers and content types are exact.
- [x] Accessibility requirements name WCAG 2.2 AA checks and a repeatable axe run.
- [x] Colour use respects measured contrast of the existing tokens.
- [x] No build step, no framework, no new dependency.

## Analysis

- [x] Spec 011 confirms the routes and shapes in contracts/ui-api-usage.md, including the `{ result, writes, auditRecord }` envelope over HTTP (011 HTTP routes contract; `result` is the 009 service result).
- [x] Spec 011 confirms Bearer token auth on every route except `GET /api/health`, and the `GET /api/whoami` route (011 HTTP routes contract, auth rule and route table).
- [x] Spec 012 confirms finding resolution values (`fixed`, `accepted-risk`, `false-positive`).
- [x] Spec 016 owns the impact report and trace result, and spec 015 owns the context manifest; contracts/ui-api-usage.md reads only fields those data models define.
- [x] Transitions send no `expectedVersion` (FR-006 reworded to match the 009 contract, `transition`).
