# CI workflows

## .github/workflows/ci.yml

Triggers: `pull_request`, `push` to `main`, `schedule` (`0 3 * * 1`, Monday 03:00 UTC), `workflow_dispatch` with input `scale` (`1000` or `10000`).

| Job | Runs on | Node | Steps | Fails when |
| --- | --- | --- | --- | --- |
| `test` | ubuntu-latest, windows-latest, macos-latest | 22, 24 | checkout; setup-node with npm cache; `npm ci`; `npm test`; `npm pack`; in a new temp folder `npx --yes <path to tgz> --help` | any test fails; pack or `--help` exits non-zero |
| `coverage` | ubuntu-latest | 22 | `npm ci`; `npm run test:coverage` | line coverage of `src/**` < 85% |
| `offline` | ubuntu-latest | 22 | `npm ci`; then with `NODE_OPTIONS=--import=./test/support/block-network.js` run `npm test` | any test touches a non-loopback host |
| `bench` | ubuntu-latest | 22 | `npm ci`; `npm run bench -- --scale 1000` on PR and push; `--scale 10000` on schedule or dispatch; upload `benchmarks/results/` with `actions/upload-artifact` | a target in data-model.md is missed |
| `quality` | ubuntu-latest | 22 | `npm ci`; `npm run bench:quality` | a gated quality target is missed |

`npm ci` happens before `NODE_OPTIONS` is set, so install can reach the registry.

Use pinned major versions: `actions/checkout@v4`, `actions/setup-node@v4`, `actions/upload-artifact@v4`. Set `permissions: contents: read` at the top.

## .github/workflows/release.yml

Trigger: push of a tag matching `v*`.

Steps:

1. checkout, setup-node 22 with `registry-url: https://registry.npmjs.org`.
2. Check `github.ref_name` equals `v` + `package.json` version. Else fail.
3. `npm ci`, `npm test`, `npm run test:coverage`, `npm run bench:quality -- --release`.
4. `npm publish --provenance --access public` with `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`.

Permissions: `contents: read`, `id-token: write` (needed for provenance).

## test/support/block-network.js

Loaded with `--import`. It patches, before any test module loads:

- `net.connect`, `net.createConnection`, `net.Socket.prototype.connect`
- `tls.connect`
- `dns.lookup`, `dns.promises.lookup`
- `globalThis.fetch`

Allowed hosts: `127.0.0.1`, `::1`, `localhost`, and Unix socket or named pipe paths (used by the MCP stdio tests through child processes). Anything else throws `Error("Network access blocked: <host>")`.

Test `test/block-network.test.js` (runs only when `process.env.SPECCRAFT_OFFLINE_TEST === "1"`, which the offline job sets): `blocks fetch to example.com`, `allows a server on 127.0.0.1`.
