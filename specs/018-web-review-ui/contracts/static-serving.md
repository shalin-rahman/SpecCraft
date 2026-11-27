# Static serving contract

New module `src/static-ui.js`:

```js
export function createUiHandler({ uiRoot, stylesPath })
// → async (req, res) => boolean   // true if it handled the request
```

`src/http-server.js` calls it before API routing for any path that is `/`, `/ui` or starts with `/ui/`. Defaults: `uiRoot = <package dir>/web/review`, `stylesPath = <package dir>/styles.css`, resolved from `import.meta.url` so it works when installed from npm.

## Rules

1. Only `GET` and `HEAD`. Others get 404 `NOT_FOUND` with `details.allowed: ["GET", "HEAD"]`, the same rule as spec 011 (spec.md edge cases, wrong method on a known path).
2. `/` and `/ui` → 302 `Location: /ui/`.
3. `/ui/` → `index.html`.
4. `/ui/styles.css` → the file at `stylesPath`.
5. Otherwise: take the path after `/ui/`, `decodeURIComponent` it (a decode error → 404), reject if it contains `\`, a NUL byte, or a segment equal to `..` or starting with `.`, then `path.resolve(uiRoot, rel)` and check the result starts with `uiRoot + path.sep`. Any failure → 404.
6. The file must exist and be a regular file (`fs.stat().isFile()`), not a symlink target outside `uiRoot` (`fs.realpath` check). Else 404.
7. Extension allow list:

| Extension | Content-Type |
| --- | --- |
| `.html` | `text/html; charset=utf-8` |
| `.js` | `text/javascript; charset=utf-8` |
| `.css` | `text/css; charset=utf-8` |
| `.svg` | `image/svg+xml` |
| `.ico` | `image/x-icon` |

Other extensions → 404.

8. Headers on every 200: the CSP from spec FR-003, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-cache`.
9. 404 body is plain text `Not found`, no path echoed.
