import test from "node:test";
import assert from "node:assert/strict";
import { THRESHOLDS, judge, measureStoreWriteList, p95 } from "../benchmarks/run.js";

const passing = {
  scanFullMs: 1, scanPeakRssMb: 1, incrementalSyncMs: 1, readP95Ms: 1, mcpP95Ms: 1, contextMs: 1, contextOverBudget: 0,
  storeWriteListMs: 1
};

test("p95 of 1..100 is 95", () => {
  assert.equal(p95(Array.from({ length: 100 }, (_, index) => 100 - index)), 95);
});

test("p95 of one sample is that sample", () => {
  assert.equal(p95([7]), 7);
  assert.throws(() => p95([]), TypeError);
});

test("judge fails scanFullMs above the 1k gate", () => {
  const { verdicts, pass } = judge({ ...passing, scanFullMs: 10000 }, 1000);
  assert.equal(verdicts.scanFullMs, "fail");
  assert.equal(pass, false);
  assert.equal(judge(passing, 1000).pass, true);
});

test("judge fails contextOverBudget above zero", () => {
  assert.equal(judge({ ...passing, contextOverBudget: 1 }, 1000).verdicts.contextOverBudget, "fail");
  assert.equal(judge({ ...passing, contextOverBudget: 0 }, 1000).verdicts.contextOverBudget, "pass");
});

test("judge uses 10k targets when scale is 10000", () => {
  assert.equal(judge({ ...passing, scanFullMs: 30000 }, 10000).verdicts.scanFullMs, "pass");
  assert.equal(judge({ ...passing, scanFullMs: 30000 }, 1000).verdicts.scanFullMs, "fail");
  assert.equal(THRESHOLDS[10000].scanFullMs, 60000);
});

test("judge gates storeWriteListMs at 2000 on both scales and flags missing metrics", () => {
  for (const scale of [1000, 10000]) {
    assert.equal(judge({ ...passing, storeWriteListMs: 2000 }, scale).verdicts.storeWriteListMs, "fail");
    assert.equal(judge({ ...passing, storeWriteListMs: 1999 }, scale).verdicts.storeWriteListMs, "pass");
  }
  const { storeWriteListMs, ...partial } = passing;
  const result = judge(partial, 1000);
  assert.equal(result.verdicts.storeWriteListMs, "missing");
  assert.equal(result.pass, false);
});

test("measureStoreWriteList writes and lists the items and returns milliseconds", async () => {
  const ms = await measureStoreWriteList({ items: 60 });
  assert.ok(Number.isInteger(ms) && ms >= 0);
});
