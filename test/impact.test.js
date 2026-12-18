// Spec 016 T007-T010: impact analysis and trace.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mergeTraversals, startNodesForPaths } from "../src/impact.js";
import { createSpecService } from "../src/spec-service.js";
import { stableStringify } from "../src/stable-json.js";
import { FIXED_CLOCK, HUMAN, copyFixture } from "./helpers/spec-fixture.js";
import { withLibrary } from "./helpers/library-fixture.js";

async function withFixture(fn) {
  const { dir, cleanup } = await copyFixture();
  try {
    return await fn(dir, createSpecService({ root: dir, actor: HUMAN, clock: FIXED_CLOCK }));
  } finally {
    await cleanup();
  }
}

async function rejectsCode(promise, code, check = () => {}) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    check(error);
    return true;
  });
}

const ids = (report) => report.affected.map((entry) => entry.id);
const entry = (report, id) => report.affected.find((item) => item.id === id);

// Every file under `dir` with its size and mtime, to show a call wrote nothing.
async function listing(dir) {
  const result = {};
  async function walk(current, prefix) {
    for (const item of await readdir(current, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      const absolute = join(current, item.name);
      if (item.isDirectory()) await walk(absolute, path);
      else {
        const info = await stat(absolute);
        result[path] = `${info.size}:${info.mtimeMs}`;
      }
    }
  }
  await walk(dir, "");
  return result;
}

// ---------- T007 start nodes and merge ----------

test("changed file starts at file and its symbols", () => {
  const codeGraph = {
    nodes: [
      { id: "src/a.js", type: "file" },
      { id: "src/a.js#one", type: "symbol", file: "src/a.js" },
      { id: "src/a.js#two", type: "symbol", file: "src/a.js" },
      { id: "src/b.js", type: "file" },
      { id: "src/b.js#three", type: "symbol", file: "src/b.js" }
    ]
  };
  assert.deepEqual(startNodesForPaths(codeGraph, { changed: ["src/a.js"] }, []), [
    "code:src/a.js", "code:src/a.js#one", "code:src/a.js#two"
  ]);
});

test("removed file starts at link endpoints naming it", () => {
  const links = [
    { id: "LINK-0001", from: "REQ-0001", to: "code:src/gone.js#fn", type: "implemented-in", status: "approved" },
    { id: "LINK-0002", from: "REQ-0002", to: "code:src/gone.js", type: "implemented-in", status: "proposed" },
    { id: "LINK-0003", from: "REQ-0003", to: "code:src/gone.js#old", type: "implemented-in", status: "rejected" },
    { id: "LINK-0004", from: "REQ-0004", to: "code:src/kept.js#fn", type: "implemented-in", status: "approved" }
  ];
  assert.deepEqual(startNodesForPaths({ nodes: [] }, { removed: ["src/gone.js"] }, links), ["code:src/gone.js", "code:src/gone.js#fn"]);
});

const step = (from, to, link) => (link ? { from, type: "relates-to", to, link, status: "approved" } : { from, type: "imports", to });

test("merge keeps shortest path", () => {
  const merged = mergeTraversals([
    { id: "REQ-0002", node: {}, steps: [step("a", "b", "LINK-0001"), step("b", "REQ-0002", "LINK-0002")] },
    { id: "REQ-0002", node: {}, steps: [step("c", "REQ-0002", "LINK-0009")] }
  ]);
  assert.deepEqual(merged.get("REQ-0002").steps.map((item) => item.link), ["LINK-0009"]);
});

test("merge breaks ties by link id", () => {
  const merged = mergeTraversals([
    { id: "REQ-0002", node: {}, steps: [step("a", "REQ-0002", "LINK-0007")] },
    { id: "REQ-0002", node: {}, steps: [step("c", "REQ-0002", "LINK-0003")] },
    { id: "REQ-0002", node: {}, steps: [step("d", "REQ-0002", "LINK-0005")] }
  ]);
  assert.deepEqual(merged.get("REQ-0002").steps.map((item) => item.link), ["LINK-0003"]);
});

// ---------- T008 impact reports on the fixture ----------

test("impact REQ-0001 lists RULE-0001 WF-0001 API-0001 REQ-0004", () => withFixture(async (dir, service) => {
  const report = await service.impact({ id: "REQ-0001" });
  assert.deepEqual(ids(report), ["API-0001", "REQ-0004", "RULE-0001", "WF-0001"]);
  assert.deepEqual(report.links, ["LINK-0001", "LINK-0002", "LINK-0003", "LINK-0004", "LINK-0005", "LINK-0007"]);
  assert.deepEqual(report.source, { kind: "id", id: "REQ-0001", computedFrom: "input", status: "approved" });
  assert.deepEqual(report.changedCode, []);
  for (const item of report.affected) assert.ok(item.path.length >= 1 && item.path.every((part) => part.from && part.to && part.type));
}));

test("REQ-0004 entry has linkStatus proposed", () => withFixture(async (dir, service) => {
  const report = await service.impact({ id: "REQ-0001" });
  assert.equal(entry(report, "REQ-0004").linkStatus, "proposed");
  assert.deepEqual(entry(report, "REQ-0004").path, [
    { from: "REQ-0004", type: "contradicts", to: "REQ-0001", link: "LINK-0005", status: "proposed" }
  ]);
  assert.equal(entry(report, "RULE-0001").linkStatus, "approved");
  assert.equal(report.summary.proposedOnly, 1);
}));

// Spec 023 (D-39): before, this walked routes.js -> transactions.js and reached REQ-0003 at distance 4. Imports are now
// walked one level from the changed file only, so REQ-0003 (transactions) is no longer reported.
test("impact paths src/membership.js makes REQ-0001 direct via LINK-0004 and stops at one level of imports", () => withFixture(async (dir, service) => {
  const report = await service.impact({ paths: ["src/membership.js"] });
  const req1 = entry(report, "REQ-0001");
  assert.equal(req1.severity, "direct");
  assert.deepEqual(req1.path, [
    { from: "REQ-0001", type: "implemented-in", to: "code:src/membership.js#closeMembership", link: "LINK-0004", status: "approved" }
  ]);
  for (const id of ["API-0001", "WF-0001", "RULE-0001", "REQ-0004"]) assert.equal(entry(report, id).severity, "indirect", id);
  assert.ok(!report.affected.some((candidate) => candidate.id === "REQ-0003"));
  assert.equal(entry(report, "REQ-0004").linkStatus, "proposed");
  assert.deepEqual(report.summary, { items: 5, direct: 1, indirect: 4, links: 6, tests: 2, changesets: 0, proposedOnly: 1 });
  assert.equal(report.message, "5 items affected (1 direct), 2 tests, 0 open changesets.");
  assert.deepEqual(report.tests.map((test) => [test.id, test.via]), [
    ["code:test/membership.test.js", "imports"],
    ["code:test/membership.test.js#test:closes a membership with zero balance", "defines"]
  ]);
  assert.deepEqual(report.changedCode, [{
    path: "src/membership.js", change: "changed",
    symbols: ["code:src/membership.js#closeMembership", "code:src/membership.js#reopenMembership", "code:src/membership.js#requestClosure"]
  }]);
}));

test("indirect entries carry a full link path", () => withFixture(async (dir, service) => {
  const report = await service.impact({ paths: ["src/membership.js"] });
  for (const item of report.affected.filter((candidate) => candidate.severity === "indirect")) {
    assert.equal(item.path.length, item.distance, item.id);
    assert.ok(item.path.at(-1).link, `${item.id} ends on a link`);
    for (let index = 1; index < item.path.length; index += 1) {
      const previous = item.path[index - 1];
      const shared = [previous.from, previous.to].filter((node) => [item.path[index].from, item.path[index].to].includes(node));
      assert.ok(shared.length > 0, `${item.id} step ${index} joins the previous step`);
    }
  }
  assert.deepEqual(entry(report, "REQ-0004").path.map((part) => part.link ?? part.type), ["LINK-0004", "LINK-0005"]);
}));

test("tests list holds the zero-balance test", () => withFixture(async (dir, service) => {
  const report = await service.impact({ id: "REQ-0001" });
  assert.deepEqual(report.tests, [
    { id: "code:test/membership.test.js", via: "LINK-0007", distance: 1 },
    { id: "code:test/membership.test.js#test:closes a membership with zero balance", via: "defines", distance: 2 }
  ]);
}));

test("open changeset targeting REQ-0001 is listed", () => withFixture(async (dir, service) => {
  const { item: req } = await service.getItem("REQ-0001");
  await service.createChangeset({
    title: "Tighten closure", rationale: "Officer approval wording",
    operations: [{ op: "update", target: "REQ-0001", baseVersion: req.version, patch: { statement: "A membership closes only with officer approval." } }]
  });
  const report = await service.impact({ id: "RULE-0001" });
  assert.deepEqual(report.changesets, [{ id: "CS-0001", title: "Tighten closure", status: "open", targets: ["REQ-0001"] }]);
  assert.equal(report.summary.changesets, 1);
  const unrelated = await service.impact({ paths: ["src/transactions.js"] });
  assert.equal(unrelated.changesets.some((item) => item.id === "CS-0001"), ids(unrelated).includes("REQ-0001"));
}));

test("rejected link is not followed", () => withFixture(async (dir, service) => {
  await service.transitionLink("LINK-0005", { action: "reject", rationale: "Not a contradiction" });
  const report = await service.impact({ id: "REQ-0001" });
  assert.equal(ids(report).includes("REQ-0004"), false);
  assert.equal(report.links.includes("LINK-0005"), false);
}));

test("path with no symbols or links appears only in changedCode", () => withFixture(async (dir, service) => {
  const report = await service.impact({ paths: ["README.md"] });
  assert.deepEqual(report.changedCode, [{ path: "README.md", change: "changed", symbols: [] }]);
  assert.deepEqual(report.affected, []);
  assert.deepEqual(report.tests, []);
  assert.deepEqual(report.links, []);
}));

test("report is byte-identical across two runs", () => withFixture(async (dir, service) => {
  const first = stableStringify(await service.impact({ paths: ["src/membership.js", "src/routes.js"] }));
  const second = stableStringify(await service.impact({ paths: ["src/routes.js", "src/membership.js"] }));
  assert.equal(first, second);
}));

test("impact on a deprecated item starts there and notes the status", () => withFixture(async (dir, service) => {
  await service.transition("REQ-0004", { action: "deprecate", rationale: "Out of scope" });
  const report = await service.impact({ id: "REQ-0004" });
  assert.equal(report.source.status, "deprecated");
  assert.equal(entry(report, "REQ-0001").distance, 1);
}));

// ---------- T009 service input forms and errors ----------

test("no form gives VALIDATION_FAILED", () => withFixture(async (dir, service) => {
  await rejectsCode(service.impact({}), "VALIDATION_FAILED");
  await rejectsCode(service.impact(), "VALIDATION_FAILED");
}));

test("two forms give VALIDATION_FAILED", () => withFixture(async (dir, service) => {
  await rejectsCode(service.impact({ id: "REQ-0001", paths: ["src/membership.js"] }), "VALIDATION_FAILED");
  await rejectsCode(service.impact({ id: "REQ-0001", changed: true }), "VALIDATION_FAILED");
}));

test("unknown id gives NOT_FOUND", () => withFixture(async (dir, service) => {
  await rejectsCode(service.impact({ id: "REQ-0999" }), "NOT_FOUND");
  await rejectsCode(service.impact({ id: "code:src/nowhere.js#fn" }), "NOT_FOUND");
}));

test("../x gives PATH_OUTSIDE_ROOT", () => withFixture(async (dir, service) => {
  await rejectsCode(service.impact({ paths: ["../x"] }), "PATH_OUTSIDE_ROOT");
}));

test("changed without cache gives no-scan-cache", () => withFixture(async (dir, service) => {
  await rejectsCode(service.impact({ changed: true }), "VALIDATION_FAILED", (error) => assert.equal(error.details.reason, "no-scan-cache"));
}));

test("changed after edit reports src/membership.js from scan-cache", () => withFixture(async (dir, service) => {
  await service.sync();
  const file = join(dir, "src", "membership.js");
  await writeFile(file, `${await readFile(file, "utf8")}// edited\n`);
  const report = await service.impact({ changed: true });
  assert.deepEqual(report.source, { kind: "changed", paths: ["src/membership.js"], computedFrom: "scan-cache" });
  assert.equal(entry(report, "REQ-0001").severity, "direct");
}));

test("changed after removing a file starts from link endpoints", () => withFixture(async (dir, service) => {
  await service.sync();
  await unlink(join(dir, "src", "membership.js"));
  const report = await service.impact({ changed: true });
  assert.deepEqual(report.changedCode, [{ path: "src/membership.js", change: "removed", symbols: [] }]);
  assert.equal(entry(report, "REQ-0001").severity, "direct");
  assert.equal(entry(report, "REQ-0001").path[0].link, "LINK-0004");
}));

test("impact writes no file", () => withFixture(async (dir, service) => {
  await service.sync();
  await writeFile(join(dir, "src", "membership.js"), `${await readFile(join(dir, "src", "membership.js"), "utf8")}// edited\n`);
  const before = await listing(dir);
  await service.impact({ changed: true });
  await service.impact({ id: "REQ-0001" });
  await service.impact({ paths: ["src"] });
  await service.trace("REQ-0001");
  assert.deepEqual(await listing(dir), before);
}));

// ---------- T010 trace ----------

test("trace REQ-0001 depth 1 lists distance-1 items", () => withFixture(async (dir, service) => {
  const result = await service.trace("REQ-0001", { depth: 1 });
  assert.equal(result.depth, 1);
  assert.ok(result.nodes.every((node) => node.distance === 1));
  assert.deepEqual(result.nodes.filter((node) => node.status).map((node) => node.id), ["API-0001", "REQ-0004", "RULE-0001", "WF-0001"]);
  assert.deepEqual(result.nodes.find((node) => node.id === "RULE-0001").path, [
    { from: "REQ-0001", type: "governed-by", to: "RULE-0001", link: "LINK-0001", status: "approved" }
  ]);
}));

test("depth 0 and 9 give VALIDATION_FAILED", () => withFixture(async (dir, service) => {
  await rejectsCode(service.trace("REQ-0001", { depth: 0 }), "VALIDATION_FAILED");
  await rejectsCode(service.trace("REQ-0001", { depth: 9 }), "VALIDATION_FAILED");
  await rejectsCode(service.trace("REQ-0999"), "NOT_FOUND");
}));

test("trace does not follow code imports", () => withFixture(async (dir, service) => {
  const result = await service.trace("REQ-0001", { depth: 8 });
  assert.equal(result.nodes.some((node) => node.id === "REQ-0003"), false);
  assert.equal(result.nodes.some((node) => node.id === "code:src/routes.js"), false);
}));

test("trace gives code endpoints type code and no status", () => withFixture(async (dir, service) => {
  const result = await service.trace("REQ-0001");
  const code = result.nodes.filter((node) => node.id.startsWith("code:"));
  assert.deepEqual(code.map((node) => node.id), ["code:src/membership.js#closeMembership", "code:test/membership.test.js"]);
  assert.ok(code.every((node) => node.type === "code" && node.status === null));
}));

// ---------- T011 CLI ----------

test("impact prints message line", () => withFixture(async (dir) => {
  const { runCli } = await import("./helpers/cli.js");
  const result = await runCli(["impact", "REQ-0001"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.split("\n")[0], "4 items affected (4 direct), 2 tests, 0 open changesets.");
  assert.match(result.stdout, /^REQ-0004 {2}direct {2}1 {2}proposed {2}LINK-0005$/m);
  const paths = await runCli(["impact", "--paths", "src/membership.js"], { cwd: dir });
  assert.match(paths.stdout, /^REQ-0004 {2}indirect {2}2 {2}proposed {2}LINK-0004,LINK-0005$/m);
  assert.doesNotMatch(paths.stdout, /^REQ-0003 /m); // spec 023: imports are walked one level only
}));

test("impact --json prints report", () => withFixture(async (dir, service) => {
  const { parseJson, runCli } = await import("./helpers/cli.js");
  const result = await runCli(["impact", "--paths", "src/membership.js", "--json"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(stableStringify(parseJson(result.stdout)), stableStringify(await service.impact({ paths: ["src/membership.js"] })));
  await service.sync();
  const changed = parseJson((await runCli(["impact", "--changed", "--json"], { cwd: dir })).stdout);
  assert.equal(changed.source.computedFrom, "scan-cache");
}));

test("impact with two forms exits with VALIDATION_FAILED code", () => withFixture(async (dir) => {
  const { parseJson, runCli } = await import("./helpers/cli.js");
  const result = await runCli(["impact", "REQ-0001", "--changed", "--json"], { cwd: dir });
  assert.equal(result.code, 2);
  assert.equal(parseJson(result.stdout).error.code, "VALIDATION_FAILED");
  assert.equal((await runCli(["impact"], { cwd: dir })).code, 2);
}));

// ---------- T016 trace CLI ----------

test("trace prints count line and one row per node", () => withFixture(async (dir) => {
  const { runCli } = await import("./helpers/cli.js");
  const result = await runCli(["trace", "REQ-0001", "--depth", "2"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  const rows = result.stdout.trimEnd().split("\n");
  assert.equal(rows[0], "4 items and 2 code nodes reached from REQ-0001 (depth 2).");
  assert.equal(rows.length, 7);
  assert.match(result.stdout, /^RULE-0001 {2}1 {2}rule {2}approved {2}LINK-0001$/m);
  assert.match(result.stdout, /^code:test\/membership\.test\.js {2}1 {2}code {2}- {2}LINK-0007$/m);
}));

test("trace --json prints the service result", () => withFixture(async (dir, service) => {
  const { parseJson, runCli } = await import("./helpers/cli.js");
  const result = await runCli(["trace", "REQ-0001", "--depth", "2", "--json"], { cwd: dir });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(stableStringify(parseJson(result.stdout)), stableStringify(await service.trace("REQ-0001", { depth: 2 })));
}));

test("trace exits 2 on bad depth and 3 on unknown id", () => withFixture(async (dir) => {
  const { parseJson, runCli } = await import("./helpers/cli.js");
  for (const depth of ["0", "9", "1.5", "x"]) {
    const result = await runCli(["trace", "REQ-0001", "--depth", depth, "--json"], { cwd: dir });
    assert.equal(result.code, 2, depth);
    assert.equal(parseJson(result.stdout).error.code, "VALIDATION_FAILED");
  }
  assert.equal((await runCli(["trace", "REQ-0999"], { cwd: dir })).code, 3);
  assert.equal((await runCli(["trace"], { cwd: dir })).code, 2);
}));

// Spec 023: impact stops at hub items, code files, `calls` and `imports` edges, and starts from one level of importers.
const affectedIds = (report) => report.affected.map((entry) => entry.id);

test("impact of a requirement does not spread through its workflow or code file", () => withLibrary(async (service) => {
  const ids = affectedIds(await service.impact({ id: "REQ-0001" }));
  for (const id of ["RULE-0001", "WF-0001", "API-0001", "REQ-0002"]) assert.ok(ids.includes(id), `${id} missing from ${ids}`);
  for (const id of ["REQ-0003", "REQ-0008", "API-0002", "API-0003", "RULE-0003"]) assert.ok(!ids.includes(id), `${id} should not be affected`);
}));

test("impact of a workflow still follows the workflow itself", () => withLibrary(async (service) => {
  const ids = affectedIds(await service.impact({ id: "WF-0001" }));
  for (const id of ["REQ-0001", "REQ-0003", "REQ-0008"]) assert.ok(ids.includes(id), `${id} missing from ${ids}`);
}));

test("impact of a changed file reaches requirements in the files that import it", () => withLibrary(async (service) => {
  const ids = affectedIds(await service.impact({ paths: ["src/dates.js"] }));
  for (const id of ["REQ-0001", "REQ-0003", "REQ-0008"]) assert.ok(ids.includes(id), `${id} missing from ${ids}`);
}));
