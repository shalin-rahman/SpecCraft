// The library-app benchmark fixture (benchmarks/fixtures/library-app) built into a temporary store, for tests
// that need more than the membership fixture: shared workflows, shared code files and requirements without code links.
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixtureStore, readStoreDescription } from "../../benchmarks/fixture-store.js";
import { createSpecService } from "../../src/spec-service.js";
import { FIXED_CLOCK, HUMAN } from "./spec-fixture.js";

const SOURCE = fileURLToPath(new URL("../../benchmarks/fixtures/library-app", import.meta.url));

export async function withLibrary(fn) {
  const dir = await mkdtemp(join(tmpdir(), "speccraft-library-"));
  try {
    await cp(SOURCE, dir, { recursive: true });
    await rm(join(dir, "store.json"));
    await buildFixtureStore(dir, await readStoreDescription(SOURCE));
    return await fn(createSpecService({ root: dir, actor: HUMAN, clock: FIXED_CLOCK }), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
