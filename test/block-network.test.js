import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import net from "node:net";
import { test } from "node:test";
// node --test runs each test file in its own process, so loading the blocker here
// does not affect other files. The CI offline job loads it into every process instead.
import { connectHost, isAllowedHost } from "./support/block-network.js";

test("blocks fetch to example.com", async () => {
  await assert.rejects(fetch("https://example.com/"), { message: "Network access blocked: example.com" });
});

test("blocks net.connect to 93.184.216.34", () => {
  assert.throws(() => net.connect(80, "93.184.216.34"), { message: "Network access blocked: 93.184.216.34" });
  assert.throws(() => net.createConnection({ host: "93.184.216.34", port: 443 }), { message: "Network access blocked: 93.184.216.34" });
});

test("allows a server on 127.0.0.1", async () => {
  const server = createServer((request, response) => response.end("ok"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(await response.text(), "ok");
  } finally {
    server.close();
  }
});

test("treats loopback names and socket paths as allowed", () => {
  assert.equal(isAllowedHost("localhost"), true);
  assert.equal(isAllowedHost("[::1]"), true);
  assert.equal(isAllowedHost("registry.npmjs.org"), false);
  assert.equal(connectHost([{ path: "/tmp/sock" }]), null);
  assert.equal(connectHost(["\\\\.\\pipe\\speccraft"]), null);
  assert.equal(connectHost([8080]), "localhost");
});

test("blocks dns lookup of a name but not of an IP literal", async () => {
  const dns = await import("node:dns");
  assert.throws(() => dns.lookup("example.com", () => {}), { message: "Network access blocked: example.com" });
  await assert.rejects(dns.promises.lookup("example.com"), { message: "Network access blocked: example.com" });
  assert.equal((await dns.promises.lookup("0.0.0.0")).address, "0.0.0.0");
});
