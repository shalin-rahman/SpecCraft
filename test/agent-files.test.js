// Spec 017 T008-T010: agent instruction files rendered from one policy and merged between markers.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SPECCRAFT_BEGIN, SPECCRAFT_END, mergeAgentSection, renderAgentSection } from "../src/agent-files.js";
import { listToolNames } from "../src/mcp-server.js";
import { createSpecService } from "../src/spec-service.js";
import { AGENT_A, FIXED_CLOCK, HUMAN, auditCount, copyFixture, writeAgents } from "./helpers/spec-fixture.js";

const cleanups = [];
after(() => Promise.all(cleanups.map((cleanup) => cleanup())));

async function fixture() {
  const { dir, cleanup } = await copyFixture();
  cleanups.push(cleanup);
  return dir;
}

const service = (dir, actor = HUMAN) => createSpecService({ root: dir, clock: FIXED_CLOCK, actor });
const render = (target) => renderAgentSection(target, { projectName: "membership-app", toolNames: listToolNames() });

async function rejectsWith(promise, code, check = () => {}) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    check(error);
    return true;
  });
}

// Text before the begin marker and after the end marker.
function outside(text) {
  return [text.slice(0, text.indexOf(SPECCRAFT_BEGIN)), text.slice(text.indexOf(SPECCRAFT_END) + SPECCRAFT_END.length)];
}

describe("render and merge", () => {
  test("render agents target contains the MCP JSON config", () => {
    const section = render("agents");
    assert.ok(section.startsWith(`${SPECCRAFT_BEGIN}\n## SpecCraft project knowledge\n`));
    assert.ok(section.endsWith(`your user.\n${SPECCRAFT_END}`));
    assert.match(section, /\{ "mcpServers": \{ "speccraft": \{ "command": "npx", "args": \["speccraft", "mcp"\] \} \} \}/);
    assert.match(section, /for membership-app live in `\.spec\/`/);
    assert.doesNotMatch(section, /claude mcp add/);
  });

  test("render claude target contains the claude mcp add command", () => {
    const section = render("claude");
    assert.match(section, /### Connect\n\n {4}claude mcp add speccraft -- npx speccraft mcp\n/);
    assert.doesNotMatch(section, /mcpServers/);
  });

  test("render throws INTERNAL when a needed tool name is not registered", () => {
    const toolNames = listToolNames().filter((name) => name !== "spec-requirement-get");
    assert.throws(() => renderAgentSection("agents", { projectName: "x", toolNames }), (error) => {
      assert.equal(error.code, "INTERNAL");
      assert.match(error.message, /MCP tool spec-requirement-get not registered/);
      return true;
    });
  });

  test("merge creates the section in an empty file", () => {
    assert.deepEqual(mergeAgentSection("", "S"), { text: "S\n", action: "created" });
  });

  test("merge appends after one blank line when there are no markers", () => {
    const section = render("agents");
    const result = mergeAgentSection("# Rules\n\nBe kind.\n\n\n", section);
    assert.equal(result.action, "appended");
    assert.equal(result.text, `# Rules\n\nBe kind.\n\n${section}\n`);
  });

  test("merge replaces only the text between markers", () => {
    const existing = `# Top\n\n${SPECCRAFT_BEGIN}\nold\n${SPECCRAFT_END}\n\n# Bottom\n`;
    const result = mergeAgentSection(existing, `${SPECCRAFT_BEGIN}\nnew\n${SPECCRAFT_END}`);
    assert.equal(result.action, "updated");
    assert.equal(result.text, `# Top\n\n${SPECCRAFT_BEGIN}\nnew\n${SPECCRAFT_END}\n\n# Bottom\n`);
    assert.equal(mergeAgentSection(result.text, `${SPECCRAFT_BEGIN}\nnew\n${SPECCRAFT_END}`).action, "unchanged");
  });

  test("merge keeps CRLF line endings", () => {
    const result = mergeAgentSection("# Notes\r\nKeep this.\r\n", render("claude"));
    assert.equal(result.action, "appended");
    assert.equal(result.text.replace(/\r\n/g, "").includes("\n"), false, "no bare LF");
    assert.ok(result.text.startsWith("# Notes\r\nKeep this.\r\n\r\n<!-- speccraft:begin -->\r\n"));
  });

  test("merge keeps a leading BOM", () => {
    const result = mergeAgentSection("\uFEFF# Notes\n", "S");
    assert.ok(result.text.startsWith("\uFEFF# Notes\n\nS\n"));
  });

  test("merge rejects unbalanced markers", () => {
    for (const text of [`${SPECCRAFT_BEGIN}\nx\n`, `x\n${SPECCRAFT_END}\n`, `${SPECCRAFT_END}\n${SPECCRAFT_BEGIN}\n`]) {
      assert.throws(() => mergeAgentSection(text, "S"), (error) => {
        assert.equal(error.code, "VALIDATION_FAILED");
        assert.equal(error.details.fields[0].rule, "unbalanced-markers");
        return true;
      });
    }
  });

  test("merge rejects duplicate markers", () => {
    const text = `${SPECCRAFT_BEGIN}\n${SPECCRAFT_END}\n${SPECCRAFT_BEGIN}\n${SPECCRAFT_END}\n`;
    assert.throws(() => mergeAgentSection(text, "S"), (error) => error.details.fields[0].rule === "duplicate-markers");
  });
});

describe("generateAgentFiles", () => {
  test("generate writes AGENTS.md and CLAUDE.md", async () => {
    const dir = await fixture();
    const before = await auditCount(dir);
    const { result, writes, auditRecord } = await service(dir).generateAgentFiles({});
    assert.deepEqual(result.files, [
      { target: "agents", path: "AGENTS.md", action: "created" },
      { target: "claude", path: "CLAUDE.md", action: "created" }
    ]);
    assert.deepEqual(writes.map((write) => [write.path, write.action]), [["AGENTS.md", "create"], ["CLAUDE.md", "create"]]);
    assert.equal(await readFile(join(dir, "AGENTS.md"), "utf8"), `${render("agents")}\n`);
    assert.equal(await readFile(join(dir, "CLAUDE.md"), "utf8"), `${render("claude")}\n`);
    assert.equal(auditRecord.operation, "export");
    assert.equal(await auditCount(dir), before + 1);
  });

  test("generate three times leaves text outside markers byte-identical", async () => {
    const dir = await fixture();
    const handWritten = "# House rules\r\n\r\nRun the tests before you push.\r\n";
    await writeFile(join(dir, "AGENTS.md"), handWritten);
    await service(dir).generateAgentFiles({ targets: ["agents"] });
    const first = await readFile(join(dir, "AGENTS.md"), "utf8");
    for (let run = 0; run < 2; run += 1) await service(dir).generateAgentFiles({ targets: ["agents"] });
    const third = await readFile(join(dir, "AGENTS.md"), "utf8");
    assert.equal(third, first);
    assert.deepEqual(outside(third), [`${handWritten}\r\n`, "\r\n"]);
  });

  test("generate second run reports unchanged", async () => {
    const dir = await fixture();
    await service(dir).generateAgentFiles({});
    const before = await auditCount(dir);
    const second = await service(dir).generateAgentFiles({});
    assert.ok(second.result.files.every((file) => file.action === "unchanged"));
    assert.deepEqual(second.writes, []);
    assert.equal(second.auditRecord, null);
    assert.equal(await auditCount(dir), before);
  });

  // D-32 (product scope decision log): generate needs an initialized store.
  test("generate without an initialized store fails with STORE_NOT_INITIALIZED", async () => {
    const dir = await mkdtemp(join(tmpdir(), "speccraft-agents-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await rejectsWith(service(dir).generateAgentFiles({}), "STORE_NOT_INITIALIZED");
    await assert.rejects(readFile(join(dir, "AGENTS.md")), { code: "ENOENT" });
  });

  test("generate rejects an unknown target with VALIDATION_FAILED", async () => {
    const dir = await fixture();
    await rejectsWith(service(dir).generateAgentFiles({ targets: ["cursor"] }), "VALIDATION_FAILED",
      (error) => assert.equal(error.details.fields[0].rule, "unknown-target"));
  });

  test("generate with unbalanced markers writes nothing", async () => {
    const dir = await fixture();
    await writeFile(join(dir, "CLAUDE.md"), `${SPECCRAFT_BEGIN}\nhalf\n`);
    await rejectsWith(service(dir).generateAgentFiles({}), "VALIDATION_FAILED",
      (error) => assert.equal(error.details.fields[0].rule, "unbalanced-markers"));
    await assert.rejects(readFile(join(dir, "AGENTS.md")), { code: "ENOENT" });
  });

  test("generate dryRun returns writes and changes no file", async () => {
    const dir = await fixture();
    const { writes, auditRecord } = await service(dir).generateAgentFiles({ dryRun: true });
    assert.equal(writes.length, 2);
    assert.equal(auditRecord, null);
    await assert.rejects(readFile(join(dir, "AGENTS.md")), { code: "ENOENT" });
  });

  test("generate by an agent without propose permission fails with PERMISSION_DENIED", async () => {
    const dir = await fixture();
    await writeAgents(dir, { "agent-a": ["read"] });
    await rejectsWith(service(dir, AGENT_A).generateAgentFiles({}), "PERMISSION_DENIED");
  });

  test("every MCP tool name in the generated text exists in listToolNames()", () => {
    const registered = new Set(listToolNames());
    for (const target of ["agents", "claude"]) {
      const named = [...render(target).matchAll(/`(spec-[a-z-]+)`/g)].map((match) => match[1]);
      assert.ok(named.length >= 3, target);
      for (const name of named) assert.ok(registered.has(name), `${name} is not registered`);
    }
  });
});
