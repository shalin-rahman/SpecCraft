# Quickstart: check the review UI by hand

Use this before release and after any UI change. It covers AC-12 and AC-15.

## Start

```powershell
$tmp = Join-Path $env:TEMP "speccraft-ui"
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
Copy-Item -Recurse test/fixtures/membership-app $tmp
node bin/speccraft.js serve --root $tmp
```

Open `http://127.0.0.1:8787/ui/`.

## Walk through

1. Run `speccraft token create --actor human:<you> --kind human` and paste the printed token when the UI asks.
2. `#/review`: approve one proposed item with a rationale. Check the item file in `$tmp/.spec/` shows `"status": "approved"` and a new line in `$tmp/.spec/audit/`.
3. Try to approve an item with no evidence. The button is disabled and the reason is read by a screen reader.
4. `#/items`: filter by type and status; use "Load more".
5. `#/items/REQ-0001`: check evidence and trace.
6. `#/findings`: resolve one finding.
7. `#/impact/REQ-0001` and `#/context/REQ-0001`.
8. Keyboard only: Tab through each view. Focus is always visible. The skip link is first. The dialog traps focus and Escape closes it.
9. Zoom to 200% and set the window to 320 px wide. No horizontal page scroll.

## Automated accessibility check

This uses Playwright and axe through `npx`, so they are not project dependencies.

```powershell
npx --yes playwright@1 install chromium
npx --yes -p playwright@1 -p @axe-core/playwright@4 node specs/018-web-review-ui/axe-check.mjs http://127.0.0.1:8787
```

`axe-check.mjs` is a script the implementer adds next to this file (task T014). It visits the six routes, runs axe with tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, prints violations, and exits 1 if there are any. Record the result in the release checklist (spec 019).
