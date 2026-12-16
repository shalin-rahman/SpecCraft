// Runs test/*.test.js only, so fixture and generated code is never executed (spec 019, contracts/package-json.md).
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function listTestFiles(dir) {
  return readdirSync(dir).filter((name) => name.endsWith(".test.js")).sort().map((name) => join(dir, name));
}

function main(argv) {
  const args = ["--test"];
  if (argv.includes("--coverage")) {
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < 22 || (major === 22 && minor < 8)) {
      console.error(`Coverage needs Node 22.8 or newer; this is ${process.versions.node}`);
      return 2;
    }
    args.push("--experimental-test-coverage", "--test-coverage-include=src/**", "--test-coverage-lines=85");
  }
  const result = spawnSync(process.execPath, [...args, ...listTestFiles("test")], { stdio: "inherit" });
  return result.status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
