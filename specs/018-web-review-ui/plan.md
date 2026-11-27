# Implementation Plan: Web review UI

**Branch**: `018-web-review-ui` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

## Summary

A small no-build page under `web/review/`, served by `speccraft serve` at `/ui/`. Plain ES modules, a hash router, one module per view, and a fetch client over the spec 011 HTTP API. Styles reuse the tokens in the existing `styles.css`. No framework and no new dependency.

## Technical Context

**Language/Version**: browser ES2022 modules; Node.js 22+ (D-25) for the server and tests
**Dependencies**: none new
**Depends on**: spec 011 (HTTP routes, error body, Bearer token auth, `GET /api/whoami`), spec 012 (finding resolutions), spec 016 (impact report and trace result shapes) and spec 015 (context manifest shape)
**Verification**: `npm test`; manual axe check in [quickstart.md](quickstart.md)

## Decisions

1. No framework and no bundler. Six views do not justify a build step, and the package must run from `npx` with nothing else installed.
2. Hash routing. The server serves one `index.html`; no server-side route list to keep in sync.
3. A tiny `h()` builder in `dom.js` is the only way views create elements. This makes the no-`innerHTML` rule easy to test with a grep.
4. `format.js` holds all pure logic so it can be unit-tested in Node without a DOM library.
5. `review.css` imports `styles.css` with `@import url("styles.css")`, served at `/ui/styles.css`. This reuses the tokens without copying them. The last `:root` block in `styles.css` (the "Editorial treatment" block) wins, so the UI uses those values.
6. No Google Fonts link. The CSP blocks third-party origins, and local-first means no outside calls. The `font-family` stack falls back to system fonts.
7. The actor comes from the token, not from anything the UI claims (product scope D-21, one token per person). Token routes and `whoami` are owned by spec 011.
8. Approve opens a `<dialog>` with a required rationale. `showModal()` gives focus trapping and Escape handling for free.

## Affected Files

- New `web/review/index.html`, `app.js`, `api.js`, `format.js`, `dom.js`, `review.css`
- New `web/review/views/browse.js`, `item.js`, `review-queue.js`, `findings.js`, `impact.js`, `context.js`
- New `src/static-ui.js`
- `src/http-server.js`: call `createUiHandler` before API routing
- New `test/web-ui.test.js`, `test/web-format.test.js`
- `docs/user-guide.md`: add a "Review in the browser" section

## Test Plan

Node tests only; no browser in CI. Accessibility and visual checks are manual, with the steps in [quickstart.md](quickstart.md). Named tests are in [tasks.md](tasks.md).

## Risks

- The `styles.css` file was written for the marketing page. Some global rules (body background, large headings) will apply to the UI. `review.css` resets what it needs inside `.review-app`.
- If spec 011 changes response shapes, only `api.js` changes; views read the normalized shapes `api.js` returns.
