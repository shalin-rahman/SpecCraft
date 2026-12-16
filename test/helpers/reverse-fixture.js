// Shared expectations for spec 013 reverse tests. No tests in this file.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { normalizeRoutePath } from "../../src/reverse-engineer.js";

// Code facts the fixture gives on a full run (tasks.md "Fixture result").
const FIXTURE_FACTS = [
  { kind: "route", method: "POST", path: "/members/:id/close", type: "api" },
  { kind: "route", method: "POST", path: "/members/:id/reopen", type: "api" },
  { kind: "route", method: "POST", path: "/members/:id/transactions", type: "api" },
  { kind: "function", file: "src/membership.js", name: "requestClosure", type: "requirement" },
  { kind: "function", file: "src/membership.js", name: "closeMembership", type: "requirement" },
  { kind: "function", file: "src/membership.js", name: "reopenMembership", type: "requirement" },
  { kind: "function", file: "src/transactions.js", name: "createTransaction", type: "requirement" },
  { kind: "test", file: "test/membership.test.js", name: "closes a membership with zero balance", type: "test-spec" },
  { kind: "guard", file: "src/membership.js", name: "requestClosure", condition: 'member.state !== "ACTIVE"', type: "rule" },
  { kind: "guard", file: "src/membership.js", name: "closeMembership", condition: "member.balance !== 0", type: "rule" },
  { kind: "guard", file: "src/membership.js", name: "reopenMembership", condition: 'member.state !== "CLOSED"', type: "rule" },
  { kind: "guard", file: "src/transactions.js", name: "createTransaction", condition: "!ALLOWED_STATES.includes(member.state)", type: "rule" },
  { kind: "guard", file: "src/transactions.js", name: "createTransaction", condition: "amount <= 0", type: "rule" }
];

// Data model §6, rule 4 for guards: (a) a written rule linked to the function, or (b) one governing or
// constraining a requirement implemented in it.
function coveringRules(ref, rules, links) {
  const written = new Set(rules.filter((item) => item.status !== "rejected" && item.source !== "reverse-engineered").map((item) => item.id));
  const direct = links.flatMap((link) => (link.from === ref ? [link.to] : link.to === ref ? [link.from] : []));
  const requirements = new Set(links.filter((link) => link.type === "implemented-in" && link.to === ref).map((link) => link.from));
  const through = links.filter((link) => ["governed-by", "constrained-by"].includes(link.type) && requirements.has(link.from))
    .map((link) => link.to);
  return [...new Set([...direct, ...through])].filter((id) => written.has(id));
}

async function readJsonDir(directory) {
  let names = [];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return Promise.all(names.filter((name) => name.endsWith(".json"))
    .map(async (name) => JSON.parse(await readFile(join(directory, name), "utf8"))));
}

// Applies data model §6 by hand to the fixture's stored APIs and links, so counts hold before and after spec 014.
export async function expectedReverse(dir) {
  const apis = await readJsonDir(join(dir, ".spec", "items", "api"));
  const rules = await readJsonDir(join(dir, ".spec", "items", "rule"));
  const links = (await readJsonDir(join(dir, ".spec", "links"))).filter((link) => link.status !== "rejected");
  const outcomes = new Map();
  for (const fact of FIXTURE_FACTS) {
    let key;
    let by = [];
    if (fact.kind === "route") {
      key = `api|src/routes.js#${fact.method} ${fact.path}`;
      by = apis.filter((item) => item.status !== "rejected" && item.method === fact.method &&
        normalizeRoutePath(item.path) === normalizeRoutePath(fact.path)).map((item) => item.id);
    } else if (fact.kind === "function") {
      key = `requirement|${fact.file}#${fact.name}`;
      const ref = `code:${fact.file}#${fact.name}`;
      by = links.filter((link) => link.from === ref || link.to === ref).map((link) => link.id);
    } else if (fact.kind === "guard") {
      key = `rule|${fact.file}#${fact.name} if ${fact.condition}`;
      by = coveringRules(`code:${fact.file}#${fact.name}`, rules, links);
    } else {
      key = `test-spec|${fact.file}#${fact.name}`;
    }
    outcomes.set(key, by.length ? { reason: "covered", by: by.sort() } : { type: fact.type });
  }
  const candidates = [...outcomes.values()].filter((outcome) => outcome.type);
  const linkCount = candidates.filter((outcome) => outcome.type !== "test-spec").length;
  return {
    outcomes,
    candidates: candidates.length,
    links: linkCount,
    evidence: candidates.length,
    skips: outcomes.size - candidates.length,
    writes: 1 + candidates.length * 2 + linkCount
  };
}
