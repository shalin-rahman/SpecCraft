# CI workflows

## .github/workflows/ci.yml

Triggers: `pull_request`, `push` to `main`, `schedule` (`0 3 * * 1`, Monday 03:00 UTC), `workflow_dispatch` with input `scale` (`1000` or `10000`).

| Job | Runs on | Node | Steps | Fails when |
| --- | --- | --- | --- | --- |
| `test` | ubuntu-latest, windows-latest, macos-latest | 22, 24 | checkout; setup-node with npm cache; `npm ci`; `npm test`; `npm pack`; in a new temp folder `npx --yes --package <path to tgz> speccraft --help` and `--version` | any test fails; pack or `--help` exits non-zero |
| `coverage` | ubuntu-latest | 22 | `npm ci`; `npm run test:coverage` | line coverage of `src/**` < 85% |
| `offline` | ubuntu-latest | 22 | `npm ci`; then with `NODE_OPTIONS=--import=file://<workspace>/test/support/block-network.js` run `node scripts/run-tests.js` | any test touches a non-loopback host |
| `bench` | ubuntu-latest | 22 | `npm ci`; `npm run bench -- --scale 1000` on PR and push; `--scale 10000` on schedule or dispatch; upload `benchmarks/results/` with `actions/upload-artifact` | a target in data-model.md is missed |
| `quality` | ubuntu-latest | 22 | `npm ci`; `npm run bench:quality` | a gated quality target is missed |

`npm ci` happens before `NODE_OPTIONS` is set, so install can reach the registry.

Changed 2026-12-18 (task T009):

- The pack check names the bin: `npx --yes --package <tgz> speccraft`. Plain `npx --yes <tgz> --help` printed nothing and then hung with npm 11.21.3 on Windows; the `--package` form printed the version and exited 0. It also checks that the bin is called `speccraft`.
- The offline job gives the blocker as an absolute `file:` URL, because `NODE_OPTIONS` reaches the CLI processes that tests start from temporary folders, where `./test/...` does not resolve. It runs `node scripts/run-tests.js` instead of `npm test`, so npm itself does not load the blocker and try to reach the registry.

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
- `dns.lookup`, `dns.promises.lookup` (host names only: looking up an IP literal sends no query, and a server binding `0.0.0.0` does it; connections to that IP are still checked)
- `globalThis.fetch`

Allowed hosts: `127.0.0.1`, `::1`, `localhost`, and Unix socket or named pipe paths (used by the MCP stdio tests through child processes). Anything else throws `Error("Network access blocked: <host>")`.

Test `test/block-network.test.js`: `blocks fetch to example.com`, `blocks net.connect to 93.184.216.34`, `allows a server on 127.0.0.1`, plus checks of the loopback list and of DNS lookups. It imports the blocker itself and runs in every `npm test`. `node --test` runs each test file in its own process, so the patch does not reach other files. The `SPECCRAFT_OFFLINE_TEST` switch planned here is not needed and was not added.
