// One adapter per labelled set (spec 019, data-model.md "benchmarks/adapters.js"). Each takes a service
// built on a temporary copy of the case's fixture and the case, and returns the produced label keys.
// This is the only benchmark file that names the spec 012-016 service methods.

const ok = (response) => response?.result ?? response; // mutating calls return { result, writes, auditRecord }
const DEFAULT_DOC = ["docs/requirements.md"];

const reviewFindings = async (service, entry) =>
  ok(await service.reviewSpec({ paths: entry.input?.paths ?? DEFAULT_DOC })).findings;

// One key per (target, category): two vague terms on one target count once.
function findingKeys(findings, category) {
  return [...new Set(findings.filter((finding) => finding.category === category).map((finding) => `${finding.targets[0]}|${category}`))];
}

// sync lists approved implementation and test links, and, for a requirement with no approved
// implementation link, its suggested candidates. Links alone would only echo what a person already
// recorded, so req-to-impl scores the suggestions as well.
async function syncedRequirement(service, id) {
  const report = ok(await service.sync({ full: true }));
  return report.requirements.find((requirement) => requirement.id === id) ?? { implementation: [], tests: [], candidates: [] };
}

export const adapters = {
  ambiguity: async (service, entry) => findingKeys(await reviewFindings(service, entry), "ambiguity"),
  incompleteness: async (service, entry) => findingKeys(await reviewFindings(service, entry), "incompleteness"),
  contradiction: async (service, entry) => [...new Set((await reviewFindings(service, entry))
    .filter((finding) => finding.category === "contradiction")
    .map((finding) => `contradiction|${[...finding.targets].sort().join("|")}`))],
  "req-to-impl": async (service, entry) => {
    const requirement = await syncedRequirement(service, entry.input.id);
    const codes = [...requirement.implementation, ...requirement.candidates].map((link) => link.code);
    return [...new Set(codes)].map((code) => `${entry.input.id}->${code}`);
  },
  "req-to-test": async (service, entry) => {
    const requirement = await syncedRequirement(service, entry.input.id);
    return [...new Set(requirement.tests.map((link) => link.code))].map((code) => `${entry.input.id}->${code}`);
  },
  "change-impact": async (service, entry) => {
    const report = await service.impact(entry.input); // { id } or { paths }
    const root = entry.input.id ?? entry.input.paths.join(",");
    // D-39: the gate scores rows at most two stored links away ("direct plus one hop"); code-graph steps such as
    // imports and defines are not hops between knowledge items. Further rows stay in the report unscored.
    const linkHops = (affected) => affected.path.filter((step) => step.link).length;
    return [...new Set(report.affected.filter((affected) => linkHops(affected) <= 2).map((affected) => `${root}=>${affected.id}`))];
  },
  brownfield: async (service, entry) => ok(await service.reverse(entry.input ?? {})).candidates.map((candidate) => candidate.key),
  "context-relevance": async (service, entry) => (await service.buildContext({ budget: 4000, ...entry.input })).included
    .map((included) => `${entry.input.target}=>${included.id}`)
};

// Which adapter scores a set: its problem name.
export const METRIC_OF = Object.freeze({
  ambiguity: "finding",
  incompleteness: "finding",
  contradiction: "finding",
  "req-to-impl": "link",
  "req-to-test": "link",
  "change-impact": "impact",
  brownfield: "candidate",
  "context-relevance": "context"
});
