import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { checkNodeVersion } from "../src/node-version.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const PKG = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));

let packed;
function packedFiles() {
  if (!packed) {
    // Constant arguments; shell is needed on Windows, where npm is npm.cmd.
    const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: REPO, encoding: "utf8", shell: process.platform === "win32", windowsHide: true
    });
    assert.equal(result.status, 0, result.stderr);
    packed = JSON.parse(result.stdout)[0].files.map((file) => file.path.replaceAll("\\", "/"));
  }
  return packed;
}

test("package.json has bin exports files and no private flag", () => {
  assert.equal(PKG.private, undefined);
  assert.deepEqual(PKG.bin, { speccraft: "bin/speccraft.js" });
  assert.deepEqual(PKG.exports, { ".": "./src/index.js", "./package.json": "./package.json" });
  assert.deepEqual(PKG.files, ["bin/", "src/", "web/review/", "styles.css", "LICENSE", "README.md", "CHANGELOG.md"]);
  assert.equal(PKG.scripts.test, "node scripts/run-tests.js");
  assert.equal(PKG.scripts["test:coverage"], "node scripts/run-tests.js --coverage");
  assert.equal(PKG.scripts["bench:quality"], "node benchmarks/score.js");
  assert.match(readFileSync(join(REPO, "LICENSE"), "utf8"), new RegExp(`${PKG.license} License`));
});

test("npm pack --dry-run lists bin src web/review styles.css LICENSE README.md CHANGELOG.md", () => {
  const files = packedFiles();
  for (const name of ["package.json", "bin/speccraft.js", "src/index.js", "src/cli.js", "styles.css", "LICENSE", "README.md", "CHANGELOG.md"]) {
    assert.ok(files.includes(name), `${name} missing from the tarball`);
  }
  // web/review/ comes from spec 018, which is not built yet. Once it exists it must be packed.
  if (existsSync(join(REPO, "web", "review", "index.html"))) {
    assert.ok(files.includes("web/review/index.html"), "web/review/index.html missing from the tarball");
  }
});

test("npm pack --dry-run lists nothing from test specs docs benchmarks or .spec", () => {
  const leaked = packedFiles().filter((name) => /^(test|specs|docs|benchmarks|\.spec|scripts|config)\//.test(name) || /(^|\/)\.env/.test(name));
  assert.deepEqual(leaked, []);
});

test("src/index.js exports createSpecService SpecError and version", async () => {
  const api = await import("../src/index.js");
  assert.equal(typeof api.createSpecService, "function");
  assert.equal(typeof api.SpecError, "function");
  assert.equal(typeof api.ERROR_CODES, "object");
  assert.equal(typeof api.version, "string");
});

test("version equals package.json version", async () => {
  const { version } = await import("../src/index.js");
  assert.equal(version, PKG.version);
});

test("bin/speccraft.js --version prints the version and exits 0", () => {
  const result = spawnSync(process.execPath, [join(REPO, "bin", "speccraft.js"), "--version"], { cwd: REPO, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${PKG.version}\n`);
});

test("package.json engines node is >=22", () => {
  assert.deepEqual(PKG.engines, { node: ">=22" });
});

test("node version check rejects 21.9.0 and accepts 22.0.0", () => {
  assert.equal(checkNodeVersion("21.9.0"), "SpecCraft needs Node.js 22 or later. You have 21.9.0.");
  assert.equal(checkNodeVersion("22.0.0"), null);
  assert.equal(checkNodeVersion("26.15.0"), null);
  assert.match(checkNodeVersion("not-a-version"), /needs Node\.js 22/);
});
