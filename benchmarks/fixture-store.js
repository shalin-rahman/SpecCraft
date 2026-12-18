// Builds a .spec/ store from a fixture's store.json, through the service, so every record is valid
// (spec 019, labelled sets). Used by benchmarks/score.js on a temporary copy of the fixture.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createSpecService } from "../src/spec-service.js";

const CLOCK = () => new Date("2026-01-01T00:00:00.000Z");
// Approval needs a human actor. This ID marks the records as fixture data: nobody reviewed them.
export const FIXTURE_OWNER = Object.freeze({ id: "fixture-owner", kind: "human" });
const RATIONALE = "Benchmark fixture data";

function locator({ path, lines: [startLine, endLine], symbol }) {
  return symbol ? { path, startLine, endLine, symbol } : { path, startLine, endLine };
}

export async function buildFixtureStore(root, description) {
  const service = createSpecService({ root, clock: CLOCK, actor: FIXTURE_OWNER });
  await service.init({ name: description.name });
  const evidenceFor = async (entry) =>
    (await service.addEvidence({ kind: entry.kind, locator: locator(entry) })).result.item.id;

  for (const { id: expectedId, evidence, ...fields } of description.items) {
    const evidenceId = await evidenceFor(evidence);
    const { id } = (await service.createItem({ ...fields, evidence: [evidenceId] })).result.item;
    if (id !== expectedId) throw new Error(`store.json lists ${expectedId} but the service assigned ${id}`);
    await service.transition(id, { action: "propose" });
    await service.transition(id, { action: "approve", rationale: RATIONALE });
  }
  for (const { evidence, status = "approved", ...link } of description.links) {
    const evidenceId = await evidenceFor(evidence);
    const created = (await service.createLink({ ...link, evidence: [evidenceId], rationale: status === "approved" ? RATIONALE : "" })).result.link;
    if (created.status !== status) throw new Error(`Link ${link.from} ${link.type} ${link.to} is ${created.status}, expected ${status}`);
  }
  return service;
}

export async function readStoreDescription(fixtureRoot) {
  try {
    return JSON.parse(await readFile(join(fixtureRoot, "store.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
