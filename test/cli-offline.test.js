// AC-11 (local part): the spec 010 commands run with the network blocked. Spec 019 adds the CI job.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseJson, runCli } from "./helpers/cli.js";

test("commands work with the network blocked", async () => {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-offline-"));
  const originalFetch = globalThis.fetch;
  const originalConnect = net.Socket.prototype.connect;
  const attempts = [];
  globalThis.fetch = () => {
    attempts.push("fetch");
    throw new Error("network blocked");
  };
  net.Socket.prototype.connect = function blocked() {
    attempts.push("connect");
    throw new Error("network blocked");
  };
  try {
    await mkdir(join(dir, ".git"));
    const run = (argv) => runCli(argv, { cwd: dir });
    assert.equal((await run(["init"])).code, 0);
    const evidence = parseJson((await run(["evidence", "add", "--kind", "human-note", "--excerpt", "Agreed in review", "--json"])).stdout).result.item.id;
    const added = await run(["add", "requirement", "--title", "Offline", "--statement", "Works offline", "--field", "kind=functional",
      "--evidence", evidence, "--json"]);
    assert.equal(added.code, 0, added.stdout);
    const id = parseJson(added.stdout).result.item.id;
    assert.equal((await run(["list"])).code, 0);
    assert.equal((await run(["show", id])).code, 0);
    assert.equal((await run(["propose", id])).code, 0);
    assert.equal((await run(["approve", id, "--rationale", "Reviewed"])).code, 0);
    assert.equal((await run(["doctor"])).code, 0);
    assert.equal((await run(["audit"])).code, 0);
    assert.equal((await run(["show", "REQ-9999"])).code, 3);
    assert.deepEqual(attempts, []);
  } finally {
    globalThis.fetch = originalFetch;
    net.Socket.prototype.connect = originalConnect;
    await rm(dir, { recursive: true, force: true });
  }
});
