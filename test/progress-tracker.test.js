import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTracker,
  countPhases,
  countTasks,
  reduceEdges,
  workStatus
} from "../scripts/progress-tracker.js";

test("counts checked and open tasks and ignores other lines", () => {
  const text = "# Tasks\n- [x] T001 done\n  - [X] T002 nested done\n- [ ] T003 open\n- plain bullet\r\n- [ ] T004 open";
  assert.deepEqual(countTasks(text), { done: 2, total: 4, deferred: 0 });
});

test("counts nothing in an empty file", () => {
  assert.deepEqual(countTasks(""), { done: 0, total: 0, deferred: 0 });
});

test("counts open tasks deferred to a later spec separately", () => {
  const text = "- [x] T001 done\n- [ ] T002 open\n- [ ] T003 MCP tool. **Deferred to spec 011 (D-34).**\n- [x] T004 was deferred to spec 019, now done";
  assert.deepEqual(countTasks(text), { done: 2, total: 4, deferred: 1 });
});

test("a spec whose open tasks are all deferred is done and unblocks dependents", () => {
  assert.equal(workStatus({ done: 14, total: 16, deferred: 2 }, false), "Done, 2 deferred");
  assert.equal(workStatus({ done: 13, total: 16, deferred: 2 }, false), "In progress");
  const specs = [
    { id: "014", dir: "014-a", group: "v1", name: "A", summary: "a", deps: [] },
    { id: "015", dir: "015-b", group: "v1", name: "B", summary: "b", deps: ["014"] }
  ];
  const counts = new Map([["014", { done: 14, total: 16, deferred: 2 }], ["015", { done: 0, total: 3, deferred: 0 }]]);
  const markdown = buildTracker(specs, counts, new Map(), "2026-12-16");
  assert.match(markdown, /\| 14 \/ 16 \(2 deferred\) \| Done, 2 deferred \|/);
  assert.match(markdown, /\| 0 \/ 3 \| Ready \|/);
  assert.match(markdown, /Next up: \*\*015 B\*\*/);
  assert.match(markdown, /\| v1 product \(008 to 019\) \| 1 of 2 \| 14 of 19 \| 74% \|/);
});

test("counts tasks per heading and skips tasks before the first heading", () => {
  const text = "- [x] stray\n## Phase 1: Package\n- [x] a\n- [ ] b\n## Phase 2: CI\n- [ ] c";
  assert.deepEqual(countPhases(text), [
    { title: "Phase 1: Package", done: 1, total: 2 },
    { title: "Phase 2: CI", done: 0, total: 1 }
  ]);
});

test("picks a status from task counts and dependencies", () => {
  assert.equal(workStatus({ done: 3, total: 3 }, false), "Done");
  assert.equal(workStatus({ done: 1, total: 3 }, false), "In progress");
  assert.equal(workStatus({ done: 0, total: 3 }, true), "Ready");
  assert.equal(workStatus({ done: 0, total: 3 }, false), "Blocked");
  assert.equal(workStatus({ done: 0, total: 0 }, true), "No tasks");
});

test("drops edges that a longer path already covers", () => {
  const specs = [
    { id: "a", deps: [] },
    { id: "b", deps: ["a"] },
    { id: "c", deps: ["a", "b"] }
  ];
  assert.deepEqual(reduceEdges(specs), [["a", "b"], ["b", "c"]]);
});

test("builds the tracker with totals, next spec and phase status", () => {
  const specs = [
    { id: "001", dir: "001-x", group: "hardening", name: "X", summary: "x", deps: [] },
    { id: "008", dir: "008-y", group: "v1", name: "Y", summary: "y", deps: [] },
    { id: "009", dir: "009-z", group: "v1", name: "Z", summary: "z", deps: ["008"] },
    {
      id: "019", dir: "019-r", group: "v1", parallel: true, name: "R", summary: "r", deps: ["009"],
      phases: [
        { heading: "Phase 1", label: "1. Package", depsLabel: "009", deps: ["009"] },
        { heading: "Phase 2", label: "2. Docs", depsLabel: "phase 1", deps: [], afterPhases: true }
      ]
    }
  ];
  const counts = new Map([
    ["001", { done: 2, total: 2 }],
    ["008", { done: 0, total: 4 }],
    ["009", { done: 0, total: 4 }],
    ["019", { done: 1, total: 3 }]
  ]);
  const phases = new Map([["019", [
    { title: "Phase 1: Package", done: 1, total: 2 },
    { title: "Phase 2: Docs", done: 0, total: 1 }
  ]]]);

  const markdown = buildTracker(specs, counts, phases, "2026-11-28");

  assert.match(markdown, /Generated on 2026-11-28/);
  assert.match(markdown, /\| All specs \| 1 of 4 \| 3 of 13 \| 23% \|/);
  assert.match(markdown, /Next up: \*\*008 Y\*\*/);
  assert.match(markdown, /\| 1 \| \[008 Y\]\(\.\.\/specs\/008-y\/tasks\.md\) \| y \| none \| 0 \/ 4 \| Ready \|/);
  assert.match(markdown, /\| 2 \| .*009 Z.* \| 008 \| 0 \/ 4 \| Blocked \|/);
  assert.match(markdown, /\| — \| .*019 R.* \| see phases below \| 1 \/ 3 \| In progress \|/);
  assert.match(markdown, /\| 1\. Package \| 009 \| 1 \/ 2 \| In progress \|/);
  assert.match(markdown, /\| 2\. Docs \| phase 1 \| 0 \/ 1 \| Blocked \|/);
  assert.match(markdown, / {2}008 --> 009\n {2}009 --> 019/);
});

test("says when no v1 spec is ready", () => {
  const specs = [{ id: "008", dir: "008-y", group: "v1", name: "Y", summary: "y", deps: ["007"] }];
  const markdown = buildTracker(specs, new Map([["008", { done: 0, total: 1 }]]), new Map(), "2026-11-28");
  assert.match(markdown, /No v1 spec is ready to start/);
});
