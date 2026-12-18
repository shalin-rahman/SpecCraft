import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadAgents } from "../src/agent-permissions.js";
import { resolveCliActor, resolveRoot, severityAtOrAbove, slugActorId } from "../src/cli.js";
import { addRequirement, parseJson, runCli } from "./helpers/cli.js";
import { FIXED_TIME, auditCount, copyFixture, snapshotSpec, writeAgents } from "./helpers/spec-fixture.js";

const VERSION = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;

async function withFixture(fn) {
  const fixture = await copyFixture();
  try {
    return await fn(fixture.dir);
  } finally {
    await fixture.cleanup();
  }
}

async function emptyDir() {
  return mkdtemp(join(tmpdir(), "speccraft-cli-"));
}

const readItem = async (dir, type, id) => JSON.parse(await readFile(join(dir, ".spec", "items", type, `${id}.json`), "utf8"));
const firstLine = (text) => text.split("\n")[0];

function expectError(result, code, exitCode) {
  assert.equal(result.code, exitCode, result.stderr || result.stdout);
  assert.match(result.stderr, new RegExp(`^error: ${code}:`));
}

function errorDetails(stderr) {
  const line = stderr.split("\n").find((entry) => entry.startsWith("  details: "));
  return line ? JSON.parse(line.slice("  details: ".length)) : {};
}

describe("cli skeleton (T003)", () => {
  test("no arguments prints the command list", async () => {
    const result = await runCli([], { cwd: tmpdir() });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Usage: speccraft <command>/);
  });

  test("unknown command exits 2", async () => {
    const result = await runCli(["frobnicate"], { cwd: tmpdir() });
    expectError(result, "VALIDATION_FAILED", 2);
  });

  test("unknown flag exits 2 with usage", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["list", "--frob"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.match(result.stderr, /usage: speccraft list/);
    });
  });

  test("--version prints version", async () => {
    const result = await runCli(["--version"], { cwd: tmpdir() });
    assert.equal(result.stdout, `${VERSION}\n`);
  });

  test("global flags may come before the command", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["--root", dir, "--json", "show", "REQ-0001"], { cwd: tmpdir() });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(parseJson(result.stdout).item.id, "REQ-0001");
    });
  });

  test("slug keeps allowed characters", () => {
    assert.equal(slugActorId("Habibur Rahman Shalin"), "Habibur-Rahman-Shalin");
    assert.equal(slugActorId("  a//b  "), "a-b");
    assert.equal(slugActorId("x".repeat(80)), "x".repeat(64));
  });

  test("root walks up to .spec", async () => {
    await withFixture(async (dir) => {
      await mkdir(join(dir, "src", "deep"), { recursive: true });
      assert.equal(resolveRoot({ cwd: join(dir, "src", "deep") }), dir);
    });
  });

  test("root walks up to .git when no store", async () => {
    const dir = await emptyDir();
    try {
      await mkdir(join(dir, ".git"));
      await mkdir(join(dir, "a", "b"), { recursive: true });
      assert.equal(resolveRoot({ cwd: join(dir, "a", "b") }), dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("root flag must exist", () => {
    assert.throws(() => resolveRoot({ cwd: tmpdir(), rootFlag: "./missing-speccraft-root" }), (error) =>
      error.code === "VALIDATION_FAILED" && error.details.path === "root");
  });

  test("actor from git name", () => {
    assert.deepEqual(resolveCliActor({ env: {}, gitUserName: "Test User", osUserName: "tester" }), { kind: "human", id: "Test-User" });
  });

  test("actor from OS name when git empty", () => {
    assert.deepEqual(resolveCliActor({ env: {}, gitUserName: "", osUserName: "tester" }), { kind: "human", id: "tester" });
    assert.deepEqual(resolveCliActor({ env: {}, gitUserName: "", osUserName: "" }), { kind: "human", id: "unknown" });
  });

  test("agent env makes an agent", () => {
    assert.deepEqual(resolveCliActor({ env: { SPECCRAFT_AGENT_ID: "bot" } }), { kind: "agent", id: "bot" });
  });

  test("agent env refuses human actor flag", () => {
    assert.throws(() => resolveCliActor({ env: { SPECCRAFT_AGENT_ID: "bot" }, actorFlag: "human:dev@example.com" }), (error) =>
      error.code === "VALIDATION_FAILED" && error.details.path === "actor");
  });

  test("actor flag must exist in agents.json", () => {
    assert.throws(() => resolveCliActor({ env: {}, actorFlag: "agent:nope", agents: { actors: [] } }), (error) =>
      error.code === "VALIDATION_FAILED" && error.details.actor === "agent:nope");
  });

  test("actor flag picks entry", async () => {
    await withFixture(async (dir) => {
      await writeFile(join(dir, ".spec", "agents.json"), `${JSON.stringify({
        actors: [{ id: "human:dev@example.com", kind: "human", createdAt: FIXED_TIME }]
      })}\n`);
      const actor = resolveCliActor({ env: {}, actorFlag: "human:dev@example.com", agents: await loadAgents(dir) });
      assert.deepEqual(actor, { kind: "human", id: "dev@example.com" });
      const id = await addRequirement(dir, { extra: ["--actor", "human:dev@example.com"] });
      assert.deepEqual((await readItem(dir, "requirement", id)).createdBy, { kind: "human", id: "dev@example.com" });
    });
  });

  test("human: prefix becomes kind", () => {
    const agents = { actors: [{ id: "human:dev@example.com", kind: "human", createdAt: FIXED_TIME }] };
    const actor = resolveCliActor({ env: {}, actorFlag: "human:dev@example.com", agents });
    assert.equal(actor.kind, "human");
    assert.equal(actor.id, "dev@example.com");
  });

  test("bare --actor without kind", () => {
    assert.throws(() => resolveCliActor({ env: {}, actorFlag: "dev@example.com", agents: { actors: [] } }), (error) =>
      error.code === "VALIDATION_FAILED" && error.details.path === "actor");
  });

  test("severity gate", () => {
    assert.equal(severityAtOrAbove("high", "high"), true);
    assert.equal(severityAtOrAbove("medium", "high"), false);
    assert.equal(severityAtOrAbove("critical", "none"), false);
  });
});

describe("read commands (T006)", () => {
  test("status prints counts", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["status"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /membership-app/);
      assert.match(result.stdout, /requirement/);
    });
  });

  test("list filters by status", async () => {
    await withFixture(async (dir) => {
      const draft = await addRequirement(dir);
      const result = await runCli(["list", "--status", "approved"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      const rows = result.stdout.trimEnd().split("\n");
      assert.equal(rows.length, 13);
      assert.ok(rows.every((row) => /^\S+  approved  /.test(row)));
      assert.ok(!result.stdout.includes(draft));
    });
  });

  test("list prints next cursor", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["list", "--limit", "1"], { cwd: dir });
      assert.match(result.stdout.trimEnd().split("\n").at(-1), /^next: /);
    });
  });

  test("search finds by title", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["search", "close membership"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /^REQ-0001  approved  /m);
    });
  });

  test("show missing exits 3", async () => {
    await withFixture(async (dir) => {
      expectError(await runCli(["show", "REQ-9999"], { cwd: dir }), "NOT_FOUND", 3);
    });
  });

  test("show --json missing", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["show", "REQ-9999", "--json"], { cwd: dir });
      assert.equal(result.code, 3);
      assert.equal(parseJson(result.stdout).error.code, "NOT_FOUND");
      assert.equal(result.stderr, "");
    });
  });

  test("audit prints chain state", async () => {
    await withFixture(async (dir) => {
      await addRequirement(dir);
      const result = await runCli(["audit"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stdout.trimEnd().split("\n").at(-1), "chain: verified");
    });
  });

  test("limit must be a number", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["list", "--limit", "ten"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "limit");
    });
  });

  test("no store exits 6", async () => {
    const dir = await emptyDir();
    try {
      expectError(await runCli(["list", "--root", dir], { cwd: dir }), "STORE_NOT_INITIALIZED", 6);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("dry run on a read command prints a note", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["list", "--dry-run"], { cwd: dir });
      assert.equal(result.code, 0);
      assert.match(result.stderr, /^note: /);
    });
  });
});

describe("add and edit (T007)", () => {
  test("add creates a requirement", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["add", "requirement", "--title", "Refund approval", "--statement", "Ops approves refunds",
        "--field", "kind=functional"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(firstLine(result.stdout), "created REQ-0005");
      assert.equal((await readItem(dir, "requirement", "REQ-0005")).title, "Refund approval");
    });
  });

  test("add field parses JSON values", async () => {
    await withFixture(async (dir) => {
      const id = await addRequirement(dir, { extra: ["--field", 'actors=["ops","admin"]'] });
      const item = await readItem(dir, "requirement", id);
      assert.equal(item.kind, "functional");
      assert.deepEqual(item.actors, ["ops", "admin"]);
      const numeric = await runCli(["add", "requirement", "--title", "T", "--statement", "S", "--field", "kind=functional",
        "--field", "priority=2", "--json"], { cwd: dir });
      assert.equal(numeric.code, 2);
      assert.ok(parseJson(numeric.stdout).error.details.fields.some((field) => field.path === "priority"));
    });
  });

  test("add input file then flags", async () => {
    await withFixture(async (dir) => {
      await writeFile(join(dir, "req.json"), JSON.stringify({ title: "A", statement: "From file", kind: "functional" }));
      const result = await runCli(["add", "requirement", "--input", "req.json", "--title", "B", "--json"], { cwd: dir });
      assert.equal(result.code, 0, result.stdout);
      const item = parseJson(result.stdout).result.item;
      assert.equal(item.title, "B");
      assert.equal(item.statement, "From file");
    });
  });

  test("add input too large", async () => {
    await withFixture(async (dir) => {
      await writeFile(join(dir, "big.json"), " ".repeat(1024 * 1024 + 1));
      expectError(await runCli(["add", "requirement", "--input", "big.json"], { cwd: dir }), "PAYLOAD_TOO_LARGE", 2);
    });
  });

  test("bad field key", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["add", "requirement", "--field", "1x=2"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "field");
    });
  });

  test("add --dry-run writes nothing", async () => {
    await withFixture(async (dir) => {
      const before = await snapshotSpec(dir);
      const result = await runCli(["add", "requirement", "--title", "T", "--statement", "S", "--field", "kind=functional", "--dry-run"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /^dry run: created REQ-0005/);
      assert.deepEqual(await snapshotSpec(dir), before);
    });
  });

  test("edit approved opens changeset", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["edit", "REQ-0001", "--title", "X", "--rationale", "R"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(firstLine(result.stdout), "opened CS-0001");
    });
  });

  test("edit with idempotency key twice", async () => {
    await withFixture(async (dir) => {
      const id = await addRequirement(dir);
      const count = await auditCount(dir);
      const argv = ["edit", id, "--title", "Renamed", "--idempotency-key", "edit-1"];
      assert.equal((await runCli(argv, { cwd: dir })).code, 0);
      const second = await runCli(argv, { cwd: dir });
      assert.equal(second.code, 0, second.stderr);
      assert.equal(await auditCount(dir), count + 1);
    });
  });

  test("bad idempotency key", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["edit", "REQ-0001", "--title", "X", "--idempotency-key", "has space"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "idempotency-key");
    });
  });
});

describe("transitions (T008)", () => {
  test("approve without rationale", async () => {
    await withFixture(async (dir) => {
      const id = await addRequirement(dir, { extra: ["--evidence", "EVD-0001"] });
      assert.equal((await runCli(["propose", id], { cwd: dir })).code, 0);
      expectError(await runCli(["approve", id], { cwd: dir }), "RATIONALE_REQUIRED", 2);
      const approved = await runCli(["approve", id, "--rationale", "Reviewed"], { cwd: dir });
      assert.equal(approved.code, 0, approved.stderr);
      assert.equal((await readItem(dir, "requirement", id)).status, "approved");
    });
  });

  test("agent cannot approve", async () => {
    await withFixture(async (dir) => {
      const env = { SPECCRAFT_AGENT_ID: "bot" };
      const id = await addRequirement(dir, { env, extra: ["--evidence", "EVD-0001"] });
      const before = await snapshotSpec(dir);
      expectError(await runCli(["approve", id, "--rationale", "x", "--evidence", "EVD-0001"], { cwd: dir, env }), "HUMAN_APPROVAL_REQUIRED", 5);
      assert.deepEqual(await snapshotSpec(dir), before);
    });
  });

  test("approve link", async () => {
    await withFixture(async (dir) => {
      const created = await runCli(["link", "REQ-0002", "RULE-0001", "--type", "governed-by", "--json"], { cwd: dir });
      assert.equal(created.code, 0, created.stdout);
      const link = parseJson(created.stdout).result.link;
      assert.equal(link.status, "proposed");
      const result = await runCli(["approve", link.id, "--rationale", "R", "--evidence", "EVD-0001"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      const stored = JSON.parse(await readFile(join(dir, ".spec", "links", `${link.id}.json`), "utf8"));
      assert.equal(stored.status, "approved");
    });
  });

  test("deprecate link rejected", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["deprecate", "LINK-0001", "--rationale", "R"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "id");
    });
  });
});

describe("reviews and links (T009)", () => {
  test("review add records advisory review", async () => {
    await withFixture(async (dir) => {
      await writeAgents(dir, { "agent-b": ["read", "review"] });
      const id = await addRequirement(dir, { env: { SPECCRAFT_AGENT_ID: "agent-a" } });
      const result = await runCli(["review", "add", id, "--verdict", "comment", "--comment", "Looks fine"], {
        cwd: dir, env: { SPECCRAFT_AGENT_ID: "agent-b" }
      });
      assert.equal(result.code, 0, result.stderr);
      const review = (await readItem(dir, "requirement", id)).reviews.at(-1);
      assert.equal(review.advisory, true);
      assert.equal(review.reviewer.id, "agent-b");
    });
  });

  test("self review exits 5", async () => {
    await withFixture(async (dir) => {
      await writeAgents(dir, { "agent-a": ["read", "propose", "review"] });
      const env = { SPECCRAFT_AGENT_ID: "agent-a" };
      const id = await addRequirement(dir, { env });
      expectError(await runCli(["review", "add", id, "--verdict", "approve", "--comment", "mine"], { cwd: dir, env }), "SELF_REVIEW_FORBIDDEN", 5);
    });
  });

  test("link requires type", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["link", "REQ-0001", "API-0001"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "type");
    });
  });

  test("unlink by agent of others link", async () => {
    await withFixture(async (dir) => {
      expectError(await runCli(["unlink", "LINK-0001"], { cwd: dir, env: { SPECCRAFT_AGENT_ID: "bot" } }), "PERMISSION_DENIED", 5);
    });
  });

  test("links lists with arrows", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["links", "--from", "REQ-0001", "--type", "governed-by"], { cwd: dir });
      assert.equal(result.stdout, "LINK-0001  REQ-0001 -governed-by-> RULE-0001  approved\n");
    });
  });
});

describe("change sets, clarifications, evidence (T010)", () => {
  test("changeset create from file", async () => {
    await withFixture(async (dir) => {
      await writeFile(join(dir, "ops.json"), JSON.stringify([{ op: "update", target: "REQ-0001", baseVersion: 2, patch: { title: "New" } }]));
      const result = await runCli(["changeset", "create", "--title", "Rename", "--rationale", "Clearer", "--input", "ops.json"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(firstLine(result.stdout), "opened CS-0001");
      const shown = await runCli(["changeset", "show", "CS-0001"], { cwd: dir });
      assert.match(shown.stdout, /^CS-0001  changeset  open  v1/);
    });
  });

  test("changeset create needs input", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["changeset", "create", "--title", "T", "--rationale", "R"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "input");
    });
  });

  test("changeset apply by agent", async () => {
    await withFixture(async (dir) => {
      await runCli(["edit", "REQ-0001", "--title", "X", "--rationale", "R"], { cwd: dir });
      expectError(await runCli(["changeset", "apply", "CS-0001"], { cwd: dir, env: { SPECCRAFT_AGENT_ID: "bot" } }), "HUMAN_APPROVAL_REQUIRED", 5);
    });
  });

  test("changeset apply conflict", async () => {
    await withFixture(async (dir) => {
      const id = await addRequirement(dir);
      await writeFile(join(dir, "ops.json"), JSON.stringify([{ op: "update", target: id, baseVersion: 1, patch: { title: "Planned" } }]));
      assert.equal((await runCli(["changeset", "create", "--title", "T", "--rationale", "R", "--input", "ops.json"], { cwd: dir })).code, 0);
      assert.equal((await runCli(["edit", id, "--title", "Changed first"], { cwd: dir })).code, 0);
      expectError(await runCli(["changeset", "apply", "CS-0001"], { cwd: dir }), "VERSION_CONFLICT", 4);
      const list = await runCli(["changeset", "list", "--status", "conflicted"], { cwd: dir });
      assert.match(list.stdout, /^CS-0001  conflicted  /);
    });
  });

  test("changeset review by CS id through review add", async () => {
    await withFixture(async (dir) => {
      await runCli(["edit", "REQ-0001", "--title", "X", "--rationale", "R"], { cwd: dir });
      const result = await runCli(["review", "add", "CS-0001", "--verdict", "reject", "--comment", "No"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      const shown = await runCli(["changeset", "show", "CS-0001", "--json"], { cwd: dir });
      assert.equal(parseJson(shown.stdout).changeset.status, "rejected");
    });
  });

  test("clarify creates question", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["clarify", "REQ-0001", "Who approves?"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(firstLine(result.stdout), "created CLAR-0001");
    });
  });

  test("clarify answer", async () => {
    await withFixture(async (dir) => {
      await runCli(["clarify", "REQ-0001", "Who approves?"], { cwd: dir });
      const result = await runCli(["clarify", "answer", "CLAR-0001", "--answer", "Ops lead"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.equal((await readItem(dir, "clarification", "CLAR-0001")).state, "answered");
    });
  });

  test("evidence add code", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["evidence", "add", "--kind", "code", "--path", "src/membership.js", "--lines", "1-3"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(firstLine(result.stdout), "created EVD-0007");
      const item = await readItem(dir, "evidence", "EVD-0007");
      assert.deepEqual(item.locator, { path: "src/membership.js", startLine: 1, endLine: 3 });
    });
  });

  test("evidence lines shape", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["evidence", "add", "--kind", "code", "--path", "src/membership.js", "--lines", "3-"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "lines");
    });
  });
});

describe("JSON and error output (T011)", () => {
  test("mutation json is service result", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["add", "requirement", "--title", "T", "--statement", "S", "--field", "kind=functional", "--json"], { cwd: dir });
      assert.deepEqual(Object.keys(parseJson(result.stdout)).sort(), ["auditRecord", "result", "writes"]);
    });
  });

  test("internal error hides message", async () => {
    const boom = {
      path: ["boom"], positionals: { min: 0, max: 0, names: [] }, options: {}, needsStore: false, format: "doctor",
      run() {
        throw new Error("secret path");
      }
    };
    const result = await runCli(["boom"], { cwd: tmpdir(), commands: [boom] });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^error: INTERNAL: Internal error/);
    assert.ok(!result.stderr.includes("secret path"));
  });

  test("human output is redacted", async () => {
    await withFixture(async (dir) => {
      const id = await addRequirement(dir, { title: "Key AKIAABCDEFGHIJKLMNOP leaked" });
      const result = await runCli(["show", id], { cwd: dir });
      assert.match(result.stdout, /\[REDACTED\]/);
      assert.ok(!result.stdout.includes("AKIAABCDEFGHIJKLMNOP"));
    });
  });

  test("EPIPE is ignored", async () => {
    await withFixture(async (dir) => {
      const stdout = { write() { throw Object.assign(new Error("closed"), { code: "EPIPE" }); } };
      const result = await runCli(["list"], { cwd: dir, stdout });
      assert.equal(result.code, 0);
    });
  });
});

describe("token commands (T013)", () => {
  test("token create prints once", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["token", "create", "--actor", "agent:claude-code", "--kind", "agent"], { cwd: dir });
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /^[A-Za-z0-9_-]{43}\n$/);
      assert.match(result.stderr, /^Store it now\. It is shown once\. It expires \d{4}-\d{2}-\d{2}T[\d:.]+Z\.\n$/);
    });
  });

  test("token create --expires sets the lifetime and rejects a bad value", async () => {
    await withFixture(async (dir) => {
      const ok = await runCli(["token", "create", "--actor", "agent:claude-code", "--kind", "agent", "--expires", "30"], { cwd: dir });
      assert.equal(ok.code, 0, ok.stderr);
      // runCli uses FIXED_CLOCK, 2026-11-27T10:00:00Z.
      assert.match(ok.stderr, /expires 2026-12-27T10:00:00\.000Z\.\n$/);
      const list = await runCli(["token", "list"], { cwd: dir });
      assert.match(list.stdout, /agent:claude-code {2}agent {2}token {2}expires \d{4}-/);
      for (const value of ["0", "2.5", "soon"]) {
        const bad = await runCli(["token", "create", "--actor", "agent:x", "--kind", "agent", "--expires", value], { cwd: dir });
        expectError(bad, "VALIDATION_FAILED", 2);
      }
    });
  });

  test("agent cannot create token", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["token", "create", "--actor", "agent:x", "--kind", "agent"], { cwd: dir, env: { SPECCRAFT_AGENT_ID: "bot" } });
      expectError(result, "PERMISSION_DENIED", 5);
      assert.equal(errorDetails(result.stderr).permission, "token");
    });
  });

  test("token dry run refused", async () => {
    await withFixture(async (dir) => {
      const result = await runCli(["token", "create", "--actor", "agent:x", "--kind", "agent", "--dry-run"], { cwd: dir });
      expectError(result, "VALIDATION_FAILED", 2);
      assert.equal(errorDetails(result.stderr).path, "options");
    });
  });

  test("token list hides hashes", async () => {
    await withFixture(async (dir) => {
      await runCli(["token", "create", "--actor", "agent:claude-code", "--kind", "agent"], { cwd: dir });
      for (const argv of [["token", "list"], ["token", "list", "--json"]]) {
        const result = await runCli(argv, { cwd: dir });
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /agent:claude-code/);
        assert.ok(!result.stdout.includes("sha256:"));
      }
    });
  });

  test("token revoke", async () => {
    await withFixture(async (dir) => {
      await runCli(["token", "create", "--actor", "agent:claude-code", "--kind", "agent"], { cwd: dir });
      const result = await runCli(["token", "revoke", "--actor", "agent:claude-code"], { cwd: dir });
      assert.equal(result.stdout, "revoked agent:claude-code\n");
    });
  });
});

