// MCP tool definitions (specs/011-mcp-http-adapters, contracts/mcp-tools.md).
// Each tool maps validated arguments to one service call. Permissions, lifecycle and self-review rules live in
// the service; `permission` here only documents what the service checks for an agent.
import { SpecError } from "./spec-errors.js";

const ITEM_PREFIXES = "REQ|RULE|WF|ENT|ACT|API|DATA|TEST|ADR|CLAR|EVD|FIND";
const TAG = { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$" };
const EVIDENCE_IDS = { type: "array", items: { type: "string", pattern: "^EVD-\\d{4,}$" }, maxItems: 100 };

// Shared sub-schemas (contract §2), copied into each tool schema so json-schema-lite needs no $ref.
const SHARED = Object.freeze({
  ItemId: { type: "string", pattern: `^(${ITEM_PREFIXES})-(\\d{4,})$` },
  AnyId: { type: "string", pattern: `^(${ITEM_PREFIXES}|LINK|CS)-(\\d{4,})$` },
  Endpoint: { type: "string", pattern: `^((${ITEM_PREFIXES})-\\d{4,}|code:[^\\s#]+(#[A-Za-z0-9_$.<>-]+)?)$` },
  RepoPath: { type: "string", minLength: 1, maxLength: 500 },
  ItemType: {
    type: "string",
    enum: ["requirement", "rule", "workflow", "entity", "actor", "api", "data-contract", "test-spec", "decision",
      "clarification", "evidence", "finding"]
  },
  Status: { type: "string", enum: ["draft", "proposed", "approved", "deprecated", "rejected"] },
  Source: { type: "string", enum: ["human", "imported", "inferred", "reverse-engineered"] },
  Severity: { type: "string", enum: ["info", "low", "medium", "high", "critical"] }
});

const MUTATION_OPTIONS = Object.freeze({
  dryRun: { type: "boolean" },
  idempotencyKey: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,200}$" }
});

const ref = (name) => structuredClone(SHARED[name]);

function objectSchema(properties, required = []) {
  const schema = { type: "object", properties: structuredClone(properties), additionalProperties: false };
  if (required.length > 0) schema.required = [...required];
  return schema;
}

// Drops undefined keys so service defaults apply.
function defined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

// Splits the shared mutation options out of the tool arguments.
function splitOptions(args) {
  const { dryRun, idempotencyKey, ...rest } = args;
  return [rest, defined({ dryRun, idempotencyKey })];
}

function readTool({ name, title, description, properties = {}, required = [], call }) {
  return {
    name, title, description,
    inputSchema: objectSchema(properties, required),
    annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    permission: "read",
    call
  };
}

function mutationTool({ name, title, description, properties, required = [], permission = "propose", idempotent = false, call }) {
  return {
    name, title, description,
    inputSchema: objectSchema({ ...properties, ...MUTATION_OPTIONS }, required),
    annotations: { readOnlyHint: false, idempotentHint: idempotent, destructiveHint: false, openWorldHint: false },
    permission,
    call(service, args) {
      const [input, options] = splitOptions(args);
      return call(service, input, options);
    }
  };
}

const PAGE_CURSOR = { type: "string", pattern: `^(${ITEM_PREFIXES})-\\d{4,}$` };

const READ_TOOLS = [
  readTool({
    name: "spec-project-get",
    title: "Get project",
    description: "Return the project record, item counts by type and status, link and change set counts, and agent permissions.",
    call: (service) => service.getProject()
  }),
  readTool({
    name: "spec-search",
    title: "Search spec items",
    description: "Search item titles, statements and tags. Deprecated and rejected items are hidden unless status is given.",
    properties: {
      q: { type: "string", minLength: 1, maxLength: 200 },
      type: ref("ItemType"),
      status: ref("Status"),
      limit: { type: "integer", minimum: 1, maximum: 100 }
    },
    required: ["q"],
    call: (service, { q, type, status, limit }) => service.search(defined({ q, type, status, limit: limit ?? 20 }))
  }),
  readTool({
    name: "spec-requirement-get",
    title: "Get requirement",
    description: "Return one requirement with its incoming and outgoing links.",
    properties: { id: { type: "string", pattern: "^REQ-\\d{4,}$" } },
    required: ["id"],
    call: (service, { id }) => service.getItem(id, { type: "requirement" })
  }),
  readTool({
    name: "spec-item-get",
    title: "Get item",
    description: "Return any item, link or change set by ID, as { item }. Items also carry their links.",
    properties: { id: ref("AnyId") },
    required: ["id"],
    async call(service, { id }) {
      if (id.startsWith("LINK-")) return { item: (await service.getLink(id)).link };
      if (id.startsWith("CS-")) return { item: (await service.getChangeset(id)).changeset };
      return service.getItem(id);
    }
  }),
  readTool({
    name: "spec-item-list",
    title: "List items",
    description: "List items filtered by type, status, source or tag, sorted by ID. Pass nextCursor back as cursor for the next page.",
    properties: {
      type: ref("ItemType"),
      status: ref("Status"),
      source: ref("Source"),
      tag: TAG,
      limit: { type: "integer", minimum: 1, maximum: 500 },
      cursor: PAGE_CURSOR
    },
    call: (service, args) => service.listItems(defined(args))
  }),
  readTool({
    name: "spec-trace",
    title: "Trace item",
    description: "Follow links from an item to related items, code and tests.",
    properties: { id: ref("ItemId"), depth: { type: "integer", minimum: 1, maximum: 8 } },
    required: ["id"],
    call: (service, { id, depth }) => service.trace(id, defined({ depth }))
  }),
  readTool({
    name: "spec-impact",
    title: "Change impact",
    description: "List items, code and tests that may be affected by a change to an item or to file paths. Give exactly one of id or paths.",
    properties: {
      id: ref("ItemId"),
      paths: { type: "array", items: ref("RepoPath"), minItems: 1, maxItems: 100 }
    },
    call(service, { id, paths }) {
      if ((id === undefined) === (paths === undefined)) {
        throw new SpecError("VALIDATION_FAILED", "Give exactly one of id or paths", {
          fields: [{ path: "/", rule: "consistency", message: "Give exactly one of id or paths" }]
        });
      }
      return service.impact(id === undefined ? { paths } : { id });
    }
  }),
  readTool({
    name: "spec-context-build",
    title: "Build context",
    description: "Compile approved requirements, rules, open conflicts and evidence for an item within a token budget.",
    properties: {
      target: ref("ItemId"),
      task: { type: "string", minLength: 1, maxLength: 2000 },
      budget: { type: "integer", minimum: 200, maximum: 200000 }
    },
    required: ["target"],
    call: (service, { target, task, budget }) => service.buildContext(defined({ target, task, budget }))
  }),
  readTool({
    name: "spec-findings-list",
    title: "List findings",
    description: "List review and sync findings by state, severity (at or above), category or target. Pass nextCursor back as cursor for the next page.",
    properties: {
      state: { type: "string", enum: ["open", "resolved", "all"] },
      severity: ref("Severity"),
      category: { type: "string", minLength: 1, maxLength: 60 },
      target: { type: "string", minLength: 1, maxLength: 500 },
      limit: { type: "integer", minimum: 1, maximum: 200 },
      cursor: { type: "string", pattern: "^FIND-\\d{4,}$" }
    },
    call: (service, args) => service.listFindings(defined(args))
  }),
  readTool({
    name: "spec-changeset-get",
    title: "Get change set",
    description: "Return a change set with its operations, reviews and conflicts.",
    properties: { id: { type: "string", pattern: "^CS-\\d{4,}$" } },
    required: ["id"],
    call: (service, { id }) => service.getChangeset(id)
  })
];

const MUTATION_TOOLS = [
  mutationTool({
    name: "spec-item-propose",
    title: "Propose item",
    description: "Create a new item as proposed, with source inferred. A human must approve it.",
    properties: {
      type: { type: "string", enum: ["requirement", "rule", "workflow", "entity", "actor", "api", "data-contract", "test-spec", "decision"] },
      title: { type: "string", minLength: 1, maxLength: 200 },
      statement: { type: "string", minLength: 1, maxLength: 4000 },
      fields: { type: "object" },
      tags: { type: "array", items: TAG, maxItems: 20 },
      evidence: EVIDENCE_IDS,
      confidence: { type: "number", minimum: 0, maximum: 0.8 }
    },
    required: ["type", "title", "statement"],
    call(service, { type, title, statement, fields = {}, tags, evidence, confidence }, options) {
      // Type-specific fields go first so they cannot replace the core fields or the source.
      return service.createItem(defined({
        ...fields, type, title, statement, tags, evidence, confidence: confidence ?? 0.5, source: "inferred"
      }), options);
    }
  }),
  mutationTool({
    name: "spec-item-update",
    title: "Update item",
    description: "Change fields of an item. On an approved item this opens a change set instead and leaves the item unchanged.",
    properties: {
      id: ref("ItemId"),
      patch: { type: "object" },
      expectedVersion: { type: "integer", minimum: 1 },
      rationale: { type: "string", maxLength: 2000 }
    },
    required: ["id", "patch", "expectedVersion"],
    call: (service, { id, patch, expectedVersion, rationale }, options) =>
      service.updateItem(id, patch, defined({ expectedVersion, rationale, ...options }))
  }),
  mutationTool({
    name: "spec-link-propose",
    title: "Propose link",
    description: "Propose a trace link between items, or between an item and code. A human must approve it.",
    properties: {
      from: ref("Endpoint"),
      to: ref("Endpoint"),
      type: { type: "string", minLength: 1, maxLength: 60 },
      evidence: EVIDENCE_IDS,
      rationale: { type: "string", maxLength: 2000 }
    },
    required: ["from", "to", "type"],
    call: (service, { from, to, type, evidence, rationale }, options) =>
      service.createLink(defined({ from, to, type, evidence, rationale }), options)
  }),
  mutationTool({
    name: "spec-changeset-create",
    title: "Create change set",
    description: "Group item creates, updates, deprecations and link changes for one human review.",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 200 },
      rationale: { type: "string", minLength: 1, maxLength: 2000 },
      operations: { type: "array", items: { type: "object" }, minItems: 1, maxItems: 100 }
    },
    required: ["title", "rationale", "operations"],
    call: (service, { title, rationale, operations }, options) => service.createChangeset({ title, rationale, operations }, options)
  }),
  mutationTool({
    name: "spec-review-add",
    title: "Add review",
    description: "Record an advisory review on an item or change set that another actor proposed. It does not change the status.",
    permission: "review",
    properties: {
      target: { type: "string", pattern: `^((${ITEM_PREFIXES})|CS)-\\d{4,}$` },
      verdict: { type: "string", enum: ["approve", "request-changes", "comment"] },
      comment: { type: "string", minLength: 1, maxLength: 2000 }
    },
    required: ["target", "verdict", "comment"],
    call(service, { target, verdict, comment }, options) {
      return target.startsWith("CS-")
        ? service.reviewChangeset(target, { verdict, comment }, options)
        : service.addReview(target, { verdict, comment }, options);
    }
  }),
  mutationTool({
    name: "spec-clarification-ask",
    title: "Ask clarification",
    description: "Open a question on an item for a human to answer.",
    properties: {
      target: ref("ItemId"),
      question: { type: "string", minLength: 1, maxLength: 2000 }
    },
    required: ["target", "question"],
    call: (service, { target, question }, options) => service.createClarification({ target, question }, options)
  }),
  mutationTool({
    name: "spec-evidence-add",
    title: "Add evidence",
    description: "Record a code, test, doc or LLM evidence pointer. For code, test and doc the excerpt is read from the file; it is redacted before it is stored.",
    properties: {
      kind: { type: "string", enum: ["code", "test", "doc", "llm"] },
      locator: {
        type: "object",
        properties: {
          path: ref("RepoPath"),
          startLine: { type: "integer", minimum: 1 },
          endLine: { type: "integer", minimum: 1 },
          symbol: { type: "string", maxLength: 200 },
          url: { type: "string", maxLength: 2000 }
        },
        additionalProperties: false
      },
      excerpt: { type: "string", maxLength: 500 },
      attachTo: ref("ItemId")
    },
    required: ["kind", "locator"],
    call: (service, { kind, locator, excerpt, attachTo }, options) =>
      service.addEvidence(defined({ kind, locator, excerpt, attachTo }), options)
  }),
  mutationTool({
    name: "spec-review-run",
    title: "Run spec review",
    description: "Check requirements for ambiguity, gaps, contradictions and duplicates. Records findings.",
    idempotent: true,
    properties: {
      paths: { type: "array", items: ref("RepoPath"), maxItems: 200 },
      ids: { type: "array", items: ref("ItemId"), maxItems: 1000 },
      llm: { type: "boolean" }
    },
    call: (service, { paths, ids, llm }, options) => service.reviewSpec(defined({ paths, ids, llm }), options)
  }),
  mutationTool({
    name: "spec-sync-run",
    title: "Run sync",
    description: "Compare approved items with the code and record coverage, drift and contradiction findings.",
    idempotent: true,
    properties: {
      paths: { type: "array", items: ref("RepoPath"), maxItems: 100 },
      full: { type: "boolean" }
    },
    call: (service, { paths, full }, options) => service.sync(defined({ paths, full }), options)
  })
];

export const TOOLS = Object.freeze([...READ_TOOLS, ...MUTATION_TOOLS].map((tool) => Object.freeze(tool)));

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

export function toolByName(name) {
  return typeof name === "string" ? BY_NAME.get(name) : undefined;
}
