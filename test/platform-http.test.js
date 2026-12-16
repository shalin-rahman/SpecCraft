import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { createToken } from "../src/actor-tokens.js";
import { createPlatformServer, isLoopbackAddress } from "../src/platform-http.js";
import { copyFixture } from "./helpers/spec-fixture.js";

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

const close = (server) => new Promise((resolve) => server.close(resolve));

async function send(baseUrl, method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

function postChunked(baseUrl, path, chunks, token) {
  const target = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path,
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` }
    }, (response) => {
      const parts = [];
      response.on("data", (chunk) => parts.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        body: JSON.parse(Buffer.concat(parts).toString("utf8"))
      }));
    });
    request.on("error", reject);
    for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

async function fixtureWithToken() {
  const fixture = await copyFixture();
  const { token } = await createToken(fixture.dir, { actor: "human:reviewer-1", kind: "human" });
  return { ...fixture, token };
}

test("HTTP item, context and removed routes", async () => {
  const { dir, cleanup, token } = await fixtureWithToken();
  const server = createPlatformServer({ root: dir, env: {} });
  try {
    const baseUrl = await listen(server);
    const item = await send(baseUrl, "GET", "/api/items/REQ-0001", { token });
    assert.equal(item.status, 200);
    assert.equal(item.body.item.id, "REQ-0001");
    const context = await send(baseUrl, "POST", "/api/context", { token, body: { target: "REQ-0001" } });
    assert.equal(context.status, 200);
    assert.equal(context.body.target, "REQ-0001");
    const scan = await send(baseUrl, "POST", "/api/scan", { token, body: { root: dir } });
    assert.equal(scan.status, 404);
    assert.equal(scan.body.error.code, "NOT_FOUND");
  } finally {
    await close(server);
    await cleanup();
  }
});

test("HTTP API requires a per-actor token", async () => {
  const { dir, cleanup, token } = await fixtureWithToken();
  const server = createPlatformServer({ root: dir, rateLimitLimit: 20, env: { PLATFORM_TOKEN: "configured-token-value-0001" } });
  try {
    const baseUrl = await listen(server);
    assert.equal(isLoopbackAddress("127.0.0.1"), true);
    assert.equal(isLoopbackAddress("::1"), true);
    assert.equal(isLoopbackAddress("::ffff:127.0.0.4"), true);
    assert.equal(isLoopbackAddress("192.168.1.4"), false);
    const anonymous = await send(baseUrl, "GET", "/api/project");
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error.code, "AUTH_REQUIRED");
    assert.equal((await send(baseUrl, "GET", "/api/project", { token: "configured-token-value-0001" })).status, 401);
    assert.equal((await send(baseUrl, "GET", "/api/project", { token })).status, 200);
  } finally {
    await close(server);
    await cleanup();
  }
});

test("rejects a repository junction whose canonical target escapes the configured root", async (t) => {
  const { dir, cleanup, token } = await fixtureWithToken();
  const outside = `${dir}-outside`;
  const link = join(dir, "linked-repository");
  await mkdir(outside);
  await writeFile(join(outside, "x.js"), "export const privateValue = 'outside';\n");
  try {
    await symlink(outside, link, "junction");
  } catch (error) {
    await rm(outside, { recursive: true, force: true });
    await cleanup();
    if (["EPERM", "EACCES", "ENOTSUP", "EINVAL"].includes(error.code)) {
      t.skip(`Junction creation is unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  const server = createPlatformServer({ root: dir, env: {} });
  try {
    const baseUrl = await listen(server);
    const result = await send(baseUrl, "POST", "/api/impact", { token, body: { paths: ["linked-repository/x.js"] } });
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, "PATH_OUTSIDE_ROOT");
  } finally {
    await close(server);
    await rm(link, { recursive: true, force: true }).catch(() => {});
    await rm(outside, { recursive: true, force: true });
    await cleanup();
  }
});

test("HTTP API bounds chunked bodies and caller-controlled rate keys", async () => {
  const { dir, cleanup, token } = await fixtureWithToken();
  const server = createPlatformServer({ root: dir, env: {}, maxBodyBytes: 8, maxProposals: 1, rateLimitLimit: 100 });
  try {
    const baseUrl = await listen(server);
    const oversized = await postChunked(baseUrl, "/api/items", ["{\"type\"", ":\"", "requirement\"}"], token);
    assert.equal(oversized.status, 413);
    assert.equal(oversized.body.error.code, "PAYLOAD_TOO_LARGE");

    // The rate key is the socket address, so changing the token does not buy more requests.
    const limited = createPlatformServer({ root: dir, env: {}, rateLimitLimit: 2 });
    try {
      const limitedUrl = await listen(limited);
      const statusWith = async (value) => (await send(limitedUrl, "POST", "/api/items", { token: value, body: {} })).status;
      assert.equal(await statusWith("caller-choice-token-00001"), 401);
      assert.equal(await statusWith("caller-choice-token-00002"), 401);
      assert.equal(await statusWith("caller-choice-token-00003"), 429);
    } finally {
      await close(limited);
    }
  } finally {
    await close(server);
    await cleanup();
  }
});
