// Scan cache and incremental scan (specs/016-impact-incremental-sync, data-model.md "Scan cache" and
// "Incremental sync steps"). The cache keeps each file's hash, stat and parse result, never its content.
// Files are read as text and parsed only; nothing scanned is executed.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { detectDrift } from "./platform-services.js";
import { DEFAULT_SCAN_SETTINGS, compareWalkOrder, hash, repositoryRootOf, scanRevision, walkSourceFiles } from "./repository-platform.js";
import { stableStringify } from "./stable-json.js";

export const SCAN_CACHE_VERSION = 1;
// Bump when parser output changes; every cache written by an older parser is then ignored.
export const PARSER_VERSION = "1";
export const SCAN_CACHE_FILE = "scan.json";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function scanSettings(settings = {}) {
  return {
    maxFiles: settings?.maxFiles ?? DEFAULT_SCAN_SETTINGS.maxFiles,
    maxFileBytes: settings?.maxFileBytes ?? DEFAULT_SCAN_SETTINGS.maxFileBytes
  };
}

export function scanSettingsHash(settings) {
  return `sha256:${createHash("sha256").update(stableStringify(scanSettings(settings))).digest("hex")}`;
}

function isCacheShape(value) {
  return isObject(value) && value.schemaVersion === SCAN_CACHE_VERSION && isObject(value.files) &&
    Object.values(value.files).every((entry) => isObject(entry) && typeof entry.hash === "string");
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

// The last parsed cache per file, reused while the file's size, mtime and ctime are unchanged (spec 029 FR-004):
// scan.json is about 26 MB at 10k files. Every caller gets the same deep-frozen object; none may change it.
const LOADED = new Map();

// Returns null when the cache is missing, unreadable, or written in another schema version.
export async function loadScanCache(specDir) {
  const file = join(specDir, ".cache", SCAN_CACHE_FILE);
  let info;
  let text;
  try {
    info = await stat(file);
    const kept = LOADED.get(file);
    if (kept && kept.size === info.size && kept.mtimeMs === info.mtimeMs && kept.ctimeMs === info.ctimeMs) return kept.value;
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      LOADED.delete(file);
      return null;
    }
    throw error;
  }
  let value = null;
  try {
    const parsed = JSON.parse(text);
    if (isCacheShape(parsed)) value = deepFreeze(parsed);
  } catch {
    value = null;
  }
  // Stat taken before the read: a file replaced in between has a new stat, so the next call reads it again.
  LOADED.set(file, { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, value });
  return value;
}

// Written to a temp name and renamed, so a crash never leaves half a file.
export async function saveScanCache(specDir, cache) {
  const directory = join(specDir, ".cache");
  await mkdir(directory, { recursive: true });
  const target = join(directory, SCAN_CACHE_FILE);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temp, stableStringify(cache));
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return cache;
}

const rangeKey = (line, endLine) => `${line}-${endLine ?? line}`;

// Same normalization as lineRangeHash in src/evidence-provider.js.
function rangeHash(lines, line, endLine) {
  return `sha256:${createHash("sha256").update(lines.slice(line - 1, endLine ?? line).join("\n")).digest("hex")}`;
}

// Hashes of every line range the evidence provider hashes, so a reused file needs no content.
export function rangeHashesFor(content, parsed) {
  const lines = String(content).replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  const result = {};
  for (const fact of [...(parsed.symbols ?? []), ...(parsed.routes ?? []), ...(parsed.tests ?? []), ...(parsed.guards ?? [])]) {
    if (!Number.isInteger(fact.line)) continue;
    const key = rangeKey(fact.line, fact.endLine);
    result[key] ??= rangeHash(lines, fact.line, fact.endLine);
  }
  return result;
}

// Returns the cached parse for a file whose hash matches its entry; otherwise parses with the real registry and
// stores the result (and its range hashes) in `entries`, which becomes the next cache.
export function createCachingRegistry(registry, entries) {
  return {
    parse(file) {
      const entry = entries[file.path];
      if (entry && entry.hash === file.hash && entry.parsed) return entry.parsed;
      const parsed = registry.parse(file);
      if (entry && entry.hash === file.hash && typeof file.content === "string") {
        entry.parsed = JSON.parse(JSON.stringify(parsed));
        entry.rangeHashes = rangeHashesFor(file.content, parsed);
      }
      return parsed;
    }
  };
}

function usableCache(cache, settingsHash) {
  return isCacheShape(cache) && cache.parserVersion === PARSER_VERSION && cache.settingsHash === settingsHash ? cache : null;
}

const underPaths = (path, paths) => paths.some((entry) => path === entry || path.startsWith(`${entry}/`));

// Steps 1-5 and 7 of data-model "Incremental sync steps". `cache` is what loadScanCache returned (or null).
// `read(absolute)` returns file text; tests inject it to count reads. The result's `cache` is ready to save once
// the caching registry has parsed every file in `reparse`.
export async function incrementalScan(root, {
  cache = null,
  settings = {},
  paths = [],
  full = false,
  // With a usable cache: walk only `paths`, none when it is empty, and keep every other cached file (spec 029).
  only = false,
  read = (absolute) => readFile(absolute, "utf8")
} = {}) {
  const limits = scanSettings(settings);
  const settingsHash = scanSettingsHash(limits);
  const valid = full ? null : usableCache(cache, settingsHash);
  const previous = valid ?? {};
  const scoped = Boolean(valid) && (paths.length > 0 || only);
  const listing = scoped && paths.length === 0
    ? { root: repositoryRootOf(root), files: [], truncated: false }
    : await walkSourceFiles(root, { ...limits, paths: scoped ? paths : undefined });

  const entries = {};
  const files = [];
  const reparse = [];
  for (const found of listing.files) {
    const old = previous.files?.[found.path];
    if (old && old.parsed && old.size === found.size && old.mtimeMs === found.mtimeMs && old.language === found.language) {
      entries[found.path] = { ...old };
      files.push({ path: found.path, language: found.language, bytes: found.size, hash: old.hash, rangeHashes: old.rangeHashes ?? {} });
      continue;
    }
    const content = await read(found.absolute);
    const fileHash = hash(content);
    const entry = { hash: fileHash, language: found.language, size: found.size, mtimeMs: found.mtimeMs };
    if (old && old.parsed && old.hash === fileHash && old.language === found.language) {
      entry.parsed = old.parsed;
      entry.rangeHashes = old.rangeHashes ?? {};
    } else {
      reparse.push(found.path);
    }
    entries[found.path] = entry;
    files.push({ path: found.path, language: found.language, bytes: found.size, hash: fileHash, content });
  }

  let truncated = listing.truncated || (only && Boolean(valid?.truncated));
  if (scoped) {
    // Files outside `paths` keep their cached entries unread (FR-007).
    for (const [path, old] of Object.entries(valid.files)) {
      if (underPaths(path, paths) || !old.parsed) continue;
      entries[path] = { ...old };
      files.push({ path, language: old.language, bytes: old.size, hash: old.hash, rangeHashes: old.rangeHashes ?? {} });
    }
    files.sort((left, right) => compareWalkOrder(left.path, right.path));
    if (files.length > limits.maxFiles) {
      for (const dropped of files.splice(limits.maxFiles)) delete entries[dropped.path];
      truncated = true;
    }
  }

  const priorFiles = isCacheShape(cache) ? Object.entries(cache.files).map(([path, entry]) => ({ path, hash: entry.hash })) : [];
  const drift = detectDrift({ scan: { files: priorFiles } }, { scan: { files: files.map(({ path, hash: fileHash }) => ({ path, hash: fileHash })) } });
  const revision = scanRevision(files);
  const scan = { root: listing.root, files, revision, truncated };
  return {
    scan,
    entries,
    reparse: reparse.sort(compareWalkOrder),
    drift,
    hadCache: isCacheShape(cache),
    // True when the cache passed the parser and settings checks and was used.
    usedCache: Boolean(valid),
    // Call after parsing: entries filled by the caching registry become the new cache.
    toCache: () => ({
      schemaVersion: SCAN_CACHE_VERSION,
      parserVersion: PARSER_VERSION,
      settingsHash,
      revision,
      truncated,
      files: Object.fromEntries(files.filter((file) => entries[file.path]?.parsed).map((file) => [file.path, entries[file.path]]))
    })
  };
}
