import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listTestFiles } from "../scripts/run-tests.js";

test("run-tests lists only test/*.test.js files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-run-tests-"));
  try {
    await mkdir(join(dir, "fixtures"));
    for (const name of ["a.test.js", "helper.js", join("fixtures", "b.test.js")]) await writeFile(join(dir, name), "");
    assert.deepEqual(listTestFiles(dir), [join(dir, "a.test.js")]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
