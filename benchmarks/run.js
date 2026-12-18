// Performance benchmark (specs/019-release-quality-gates, task T013; thresholds in data-model.md).
// `npm run bench -- --scale 1000` generates (or reuses) a synthetic repository, measures each metric, writes
// benchmarks/results/<scale>-<date>.json and exits 1 when a gate is missed. Timing lives here, not in
// `npm test`, because wall-clock limits fail at random when test files run in parallel.
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { cpus, platform, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { runRepositoryBenchmark } from "../src/benchmark.js";
import { createSpecService } from "../src/spec-service.js";
import { createSpecStore } from "../src/spec-store.js";
import { stableStringify } from "../src/stable-json.js";
import { generateFixture } from "./generate-fixture.js";

const BIN = fileURLToPath(new URL("../bin/speccraft.js", import.meta.url));
const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));
const ACTOR = Object.freeze({ kind: "human", id: "benchmark" });
const STORE_ITEMS = 1000;

// Upper limits; a metric passes when it is below its limit (contextOverBudget: at most 0).
export const THRESHOLDS = Object.freeze({
  10000: Object.freeze({
    scanFullMs: 60000, scanPeakRssMb: 1024, incrementalSyncMs: 5000, readP95Ms: 500, mcpP95Ms: 500,
    contextMs: 2000, contextOverBudget: 0, storeWriteListMs: 2000
  }),
  1000: Object.freeze({
    scanFullMs: 10000, scanPeakRssMb: 512, incrementalSyncMs: 2000, readP95Ms: 500, mcpP95Ms: 500,
    contextMs: 2000, contextOverBudget: 0, storeWriteListMs: 2000
  })
});

// Value at index ceil(0.95 * n) - 1 of the sorted samples.
export function p95(samples) {
  if (!Array.isArray(samples) || samples.length === 0) throw new TypeError("p95 needs at least one sample");
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

// Scales of 10,000 files or more use the 10k targets; anything smaller uses the 1k PR gate.
export function judge(metrics, scale) {
  const limits = scale >= 10000 ? THRESHOLDS[10000] : THRESHOLDS[1000];
  const verdicts = {};
  for (const [name, limit] of Object.entries(limits)) {
    const value = metrics[name];
    if (typeof value !== "number" || Number.isNaN(value)) verdicts[name] = "missing";
    else if (name === "contextOverBudget") verdicts[name] = value <= limit ? "pass" : "fail";
    else verdicts[name] = value < limit ? "pass" : "fail";
  }
  return { verdicts, pass: Object.values(verdicts).every((verdict) => verdict === "pass") };
}

const elapsed = (started) => performance.now() - started;
const round = (value) => Math.round(value * 10) / 10;

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

// Spec 008 SC-002: write 1,000 items in batches of 50 and list them, in a fresh store.
export async function measureStoreWriteList({ items = STORE_ITEMS } = {}) {
  const root = await mkdtemp(join(tmpdir(), "speccraft-bench-store-"));
  try {
    const at = "2026-11-27T10:00:00.000Z";
    const store = createSpecStore({ root, clock: () => new Date(at) });
    await store.init({ name: "bench" });
    const ids = Array.from({ length: items }, (_, index) => `REQ-${String(index + 1).padStart(4, "0")}`);
    const item = (id) => ({
      id, type: "requirement", title: `Requirement ${id}`, statement: `Statement for ${id}.`, status: "approved",
      source: "human", confidence: 1, kind: "functional", priority: "medium", tags: [], evidence: [], reviews: [],
      history: [], createdAt: at, updatedAt: at, createdBy: ACTOR, updatedBy: ACTOR
    });
    const started = performance.now();
    for (let index = 0; index < ids.length; index += 50) {
      await Promise.all(ids.slice(index, index + 50).map((id) => store.writeItem({ item: item(id), expectedVersion: 0 })));
    }
    const listed = await store.listItems();
    const ms = elapsed(started);
    if (listed.length !== items) throw new Error(`store listed ${listed.length} of ${items} items`);
    return Math.round(ms);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function measureSync(service, root, sources) {
  let peak = process.memoryUsage().rss;
  const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50);
  let scanFullMs;
  try {
    const started = performance.now();
    await service.sync({ full: true });
    scanFullMs = Math.round(elapsed(started));
  } finally {
    clearInterval(sampler);
  }
  peak = Math.max(peak, process.memoryUsage().rss);

  // Change 50 source files (or all, when there are fewer), then run an incremental sync.
  const changed = sources.slice(0, 50);
  for (const [index, path] of changed.entries()) {
    const absolute = join(root, path);
    const comment = path.endsWith(".py") ? "#" : "//";
    await writeFile(absolute, `${await readFile(absolute, "utf8")}${comment} benchmark edit ${index}\n`);
  }
  const started = performance.now();
  await service.sync({});
  return { scanFullMs, scanPeakRssMb: Math.round(peak / (1024 * 1024)), incrementalSyncMs: Math.round(elapsed(started)) };
}

async function measureReads(service, ids) {
  const samples = [];
  for (let n = 0; n < 200; n += 1) {
    const started = performance.now();
    if (n % 2 === 0) await service.getItem(ids[n % ids.length]);
    else await service.listItems({ limit: 50 });
    samples.push(elapsed(started));
  }
  return round(p95(samples));
}

async function measureMcp(root, ids) {
  const child = spawn(process.execPath, [BIN, "mcp"], { cwd: root, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const waiting = new Map();
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  let next = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, (error) => error && reject(error));
  });
  try {
    await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "benchmark", version: "1" } });
    const samples = [];
    for (let n = 0; n < 200; n += 1) {
      const [name, args] = n % 2 === 0 ? ["spec-requirement-get", { id: ids[n % ids.length] }] : ["spec-search", { q: "total" }];
      const started = performance.now();
      const reply = await call("tools/call", { name, arguments: args });
      samples.push(elapsed(started));
      if (reply.result?.isError) throw new Error(`${name} failed: ${reply.result.content[0].text}`);
    }
    return round(p95(samples));
  } finally {
    child.stdin.end();
    child.kill();
  }
}

// Gated on the p95 of 50 builds, like reads (D-44): single builds past 2 s came from disk and OS noise.
// The slowest build is still recorded, as raw.contextMaxMs.
async function measureContext(service, ids) {
  const samples = [];
  let over = 0;
  for (let n = 0; n < 50; n += 1) {
    const budget = 4000;
    const started = performance.now();
    const manifest = await service.buildContext({ target: ids[n % ids.length], budget });
    samples.push(elapsed(started));
    if (manifest.estimatedTokens > budget) over += 1;
  }
  return { contextMs: round(p95(samples)), contextOverBudget: over, contextMaxMs: Math.round(Math.max(...samples)) };
}

export async function runBenchmark({ scale = 1000, seed = 42, out, storeItems = STORE_ITEMS, now = () => new Date() } = {}) {
  if (!Number.isInteger(scale) || scale < 20) throw new TypeError("scale must be an integer of at least 20");
  const startedAt = now();
  // The fixture lives in the OS temp folder, outside the working tree: written inside it, the ~30,000 files of a
  // 10k sync kept git status caches, file explorers and editor watchers busy while the incremental sync was timed
  // (spec 021 tasks.md T005).
  const fixture = out ?? join(tmpdir(), "speccraft-bench", String(scale));
  // The generator refuses to overwrite a folder it did not make; regenerate so every run starts the same.
  const generated = await generateFixture({ files: scale, seed, out: fixture });
  const root = generated.root;
  const service = createSpecService({ root, actor: ACTOR });
  const ids = (await service.listItems({ type: "requirement", limit: 500 })).items.map((item) => item.id);
  if (ids.length === 0) throw new Error("the generated store has no requirements");
  const sources = [];
  for (let index = 0; index < scale && sources.length < 50; index += 1) {
    for (const extension of ["js", "ts", "py"]) {
      const path = `src/mod${Math.floor(index / 50)}/file${index}.${extension}`;
      if (await exists(join(root, path))) sources.push(path);
    }
  }

  const { contextMaxMs, ...context } = await measureContext(service, ids);
  const metrics = {
    ...(await measureSync(service, root, sources)),
    readP95Ms: await measureReads(service, ids),
    mcpP95Ms: await measureMcp(root, ids),
    ...context,
    storeWriteListMs: await measureStoreWriteList({ items: storeItems })
  };
  const { verdicts, pass } = judge(metrics, scale);
  return {
    schemaVersion: 1,
    scale,
    seed,
    startedAt: startedAt.toISOString(),
    environment: {
      os: platform(), cpu: cpus()[0]?.model ?? "unknown", cores: cpus().length,
      memoryMb: Math.round(totalmem() / (1024 * 1024)), node: process.versions.node
    },
    metrics,
    raw: { repositoryBenchmark: await runRepositoryBenchmark(root, scale), storeItems, contextMaxMs },
    verdicts,
    pass
  };
}

async function main(argv) {
  const option = (name) => {
    const at = argv.indexOf(`--${name}`);
    return at < 0 ? undefined : argv[at + 1];
  };
  const scale = Number(option("scale") ?? 1000);
  const seed = Number(option("seed") ?? 42);
  const result = await runBenchmark({ scale, seed });
  await mkdir(RESULTS, { recursive: true });
  const file = join(RESULTS, `${scale}-${result.startedAt.slice(0, 10)}.json`);
  await writeFile(file, stableStringify(result));
  for (const [name, value] of Object.entries(result.metrics)) {
    process.stdout.write(`${name.padEnd(18)} ${String(value).padStart(8)}  ${result.verdicts[name]}\n`);
  }
  process.stdout.write(`${result.pass ? "PASS" : "FAIL"}  ${file}\n`);
  return result.pass ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 2;
  });
}
