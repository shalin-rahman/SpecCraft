#!/usr/bin/env node
import { checkNodeVersion } from "../src/node-version.js";

const problem = checkNodeVersion(process.versions.node);
if (problem) {
  console.error(problem);
  process.exitCode = 1;
} else {
  // Loaded after the check, so an old Node prints the message instead of failing on newer APIs.
  const { main } = await import("../src/cli.js");
  process.exitCode = await main(process.argv.slice(2));
}
