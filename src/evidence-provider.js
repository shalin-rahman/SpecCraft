// Code facts for spec work (specs/013-brownfield-candidates, data-model.md §2).
// `CodeEvidenceProvider` is the port from decision D-06; `BabelEvidenceProvider` is the v1 provider.
// Files are read as text and parsed only. Nothing scanned is executed, imported or required.
import { createHash } from "node:crypto";
import { buildCodeGraph, isTestFile } from "./code-graph.js";
import { createDefaultParserRegistry } from "./parser-adapter.js";
import { scanRepository } from "./repository-platform.js";

export class CodeEvidenceProvider {
  // Returns CodeFacts for the files under `paths` (repository-relative, checked by the caller).
  async scan() {
    throw new Error("not implemented");
  }
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byPosition = (a, b) => compareText(a.file, b.file) || a.line - b.line || compareText(a.id, b.id);

// True when `path` equals an entry or sits under one; an empty list keeps every file.
export function inScope(path, paths) {
  if (!paths || paths.length === 0) return true;
  return paths.some((entry) => path === entry || path.startsWith(`${entry}/`));
}

// The one place that turns file text and a line range into an evidence hash; captureEvidence uses it too.
export function lineRangeHash(text, startLine, endLine) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return `sha256:${createHash("sha256").update(lines.slice(startLine - 1, endLine).join("\n")).digest("hex")}`;
}

// Parses each file once; buildCodeGraph reuses the same results through this registry.
function cachingRegistry(registry) {
  const parsed = new Map();
  return {
    parse(file) {
      if (!parsed.has(file)) parsed.set(file, registry.parse(file));
      return parsed.get(file);
    }
  };
}

function isExported(symbol, language) {
  if (language === "python") return symbol.kind !== "method" && !symbol.name.startsWith("_");
  return symbol.exported === true;
}

export class BabelEvidenceProvider extends CodeEvidenceProvider {
  constructor({ root, parserRegistry = createDefaultParserRegistry(), scanImpl = scanRepository } = {}) {
    super();
    if (typeof root !== "string" || root.length === 0) throw new TypeError("BabelEvidenceProvider needs a root");
    this.root = root;
    this.parserRegistry = parserRegistry;
    this.scanImpl = scanImpl;
  }

  async scan({ paths = [] } = {}) {
    const scan = await this.scanImpl(this.root);
    const registry = cachingRegistry(this.parserRegistry);
    const symbols = [];
    const routes = [];
    const tests = [];
    const guards = [];
    const diagnostics = [];
    for (const file of scan.files) {
      const parsed = registry.parse(file);
      diagnostics.push(...parsed.diagnostics);
      if (!inScope(file.path, paths)) continue;
      const isTest = isTestFile(file.path);
      const language = file.language;
      // A file reused from the scan cache (spec 016) has no content, only the range hashes taken when it was parsed.
      const hashed = (line, endLine) => ({
        line, endLine,
        contentHash: typeof file.content === "string"
          ? lineRangeHash(file.content, line, endLine)
          : file.rangeHashes?.[`${line}-${endLine ?? line}`] ?? null
      });
      const exportedNames = new Set(parsed.symbols.filter((symbol) => isExported(symbol, language)).map((symbol) => symbol.name));
      for (const symbol of parsed.symbols) {
        symbols.push({
          id: symbol.id, name: symbol.name, kind: symbol.kind, file: symbol.file,
          ...hashed(symbol.line, symbol.endLine ?? symbol.line), exported: isExported(symbol, language), isTest, language
        });
      }
      for (const route of parsed.routes) {
        routes.push({
          id: route.id, method: route.method, path: route.path, file: route.file,
          ...hashed(route.line, route.endLine ?? route.line), handler: route.handler ?? null, isTest, language
        });
      }
      for (const entry of parsed.tests) {
        tests.push({
          id: entry.id, name: entry.name, file: entry.file, ...hashed(entry.line, entry.endLine ?? entry.line), language
        });
      }
      for (const guard of parsed.guards ?? []) {
        guards.push({ ...guard, ...hashed(guard.line, guard.endLine), exported: exportedNames.has(guard.symbol), isTest, language });
      }
    }
    const codeGraph = buildCodeGraph(scan, { parserRegistry: registry });
    return {
      scan,
      codeGraph,
      symbols: symbols.sort(byPosition),
      routes: routes.sort(byPosition),
      tests: tests.sort(byPosition),
      guards: guards.sort(byPosition),
      diagnostics
    };
  }
}
