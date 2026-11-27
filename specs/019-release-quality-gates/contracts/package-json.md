# package.json contract

Fields to add or change. Keep `name`, `version`, `type: "module"` and `dependencies` as they are.

```json
{
  "name": "speccraft",
  "license": "<matches LICENSE>",
  "bin": { "speccraft": "bin/speccraft.js" },
  "exports": {
    ".": "./src/index.js",
    "./package.json": "./package.json"
  },
  "files": [
    "bin/",
    "src/",
    "web/review/",
    "styles.css",
    "LICENSE",
    "README.md",
    "CHANGELOG.md"
  ],
  "engines": { "node": ">=22" },
  "scripts": {
    "test": "node scripts/run-tests.js",
    "test:coverage": "node scripts/run-tests.js --coverage",
    "bench": "node benchmarks/run.js",
    "bench:quality": "node benchmarks/score.js",
    "platform": "<keep existing value>"
  },
  "repository": { "type": "git", "url": "<repository URL>" }
}
```

- Remove `"private": true`.
- Remove `test:unit` if it only duplicates `test`; search `docs/` and `.github/` for `test:unit` first and update any mention.
- `engines` is `>=22` (decision D-25). It also covers `--import` for the offline job and the coverage threshold flags (22.8+ in CI).
- `bin/speccraft.js` starts with `#!/usr/bin/env node`, checks that the `process.versions.node` major is at least 22, then calls `main(process.argv.slice(2))` from `src/cli.js`.

## src/index.js

```js
export { createSpecService } from "./spec-service.js";
export { SpecError, ERROR_CODES } from "./spec-errors.js";
export const version = "<read from package.json at build time? no: import with createRequire>";
```

Read the version with `createRequire(import.meta.url)("../package.json").version`, so it is never out of date.

## scripts/run-tests.js

```js
// node scripts/run-tests.js [--coverage]
// 1. files = readdirSync("test").filter(f => f.endsWith(".test.js")).sort().map(f => join("test", f))
// 2. args = ["--test", ...files]
// 3. with --coverage: require Node >= 22.8, else print message and exit 2;
//    add "--experimental-test-coverage", "--test-coverage-include=src/**", "--test-coverage-lines=85"
// 4. spawnSync(process.execPath, args, { stdio: "inherit" }); exit with its status
```

Explicit file listing avoids two problems: Node's default discovery runs JS under `test/fixtures/`, and Windows shells do not expand globs.
