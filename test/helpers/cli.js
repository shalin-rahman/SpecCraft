// Shared setup for spec 010 CLI tests. No tests in this file.
import { main } from "../../src/cli.js";
import { FIXED_CLOCK } from "./spec-fixture.js";

export function collector() {
  const chunks = [];
  return { write: (text) => { chunks.push(String(text)); return true; }, text: () => chunks.join("") };
}

// Runs main() with string collectors, a fixed clock and fixed Git/OS user names, so no test runs `git`.
export async function runCli(argv, { env = {}, cwd, ...io } = {}) {
  const stdout = collector();
  const stderr = collector();
  const code = await main(argv, {
    cwd, env, stdout, stderr, clock: FIXED_CLOCK, gitUserName: "Test User", osUserName: "tester", ...io
  });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

// Parses `--json` output; fails loudly when stdout is not one JSON document.
export function parseJson(stdout) {
  return JSON.parse(stdout);
}

// Adds a requirement as the default human actor and returns its ID.
export async function addRequirement(cwd, { title = "Refund approval", extra = [], env } = {}) {
  const result = await runCli(["add", "requirement", "--title", title, "--statement", `${title} statement`,
    "--field", "kind=functional", ...extra, "--json"], { cwd, env });
  if (result.code !== 0) throw new Error(`add failed: ${result.stdout}${result.stderr}`);
  return parseJson(result.stdout).result.item.id;
}
