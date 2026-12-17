// File store for project knowledge under `<root>/.spec/` (specs/008-spec-store).
// One JSON file per item, link and change set; byte-stable output; hash-chained audit log.
// Store methods do not take the store lock themselves: callers wrap each mutation in withLock (plan decision 1).
import { createHash } from "node:crypto";
import { watch } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { FileJobQueue, persistAtomically } from "./file-job-queue.js";
import { DurableAuditLog } from "./file-stores.js";
import { SpecError } from "./spec-errors.js";
import {
  ITEM_TYPES, PREFIXES, SCHEMA_VERSION, compareIds, defaultProjectSettings, formatId, parseId,
  validateChangeset, validateItem, validateLink, validateProject
} from "./spec-schema.js";
import { parseStoredJson, stableStringify } from "./stable-json.js";

const GITIGNORE_ENTRIES = [".spec/.cache/", ".spec/.lock", ".spec/audit.jsonl.lock"];
const CACHE_NAME_PATTERN = /^[a-z0-9-]+\.json$/;
const LIST_CONCURRENCY = 64;
const AUDIT_CHAIN_FIELDS = ["sequence", "previousHash", "hash", "createdAt"];

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// Parsed, validated records by absolute path, shared by every store in the process (the HTTP server builds one
// per request). An entry is reused only while the file's size, mtime, ctime and inode are unchanged; any write,
// atomic replace, checkout or in-place edit changes them, so a changed file is always read again. Opening files
// is the slow part on large stores (spec 019 benchmark, readP95Ms); stat is about ten times cheaper.
const RECORD_CACHE = new Map();
const RECORD_CACHE_LIMIT = 200_000;
// Content hashes for revision(), with the same reuse rule.
const HASH_CACHE = new Map();

const sameFile = (entry, info) => entry.size === info.size && entry.mtimeMs === info.mtimeMs &&
  entry.ctimeMs === info.ctimeMs && entry.ino === info.ino;

function rememberRecord(absolute, info, kind, value) {
  if (RECORD_CACHE.size >= RECORD_CACHE_LIMIT) RECORD_CACHE.delete(RECORD_CACHE.keys().next().value);
  const entry = { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino, kind, json: JSON.stringify(value), shared: null };
  RECORD_CACHE.set(absolute, entry);
  return entry;
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

// A cached record for a read-only caller ({ shared: true }): one deep-frozen object, built on first use and handed
// to every such caller, so a full scan copies nothing. Freezing makes a stray write throw instead of changing what
// later readers see. Other callers keep getting their own copy.
const sharedRecord = (entry) => (entry.shared ??= deepFreeze(JSON.parse(entry.json)));

// ---------- read snapshots for long-running servers (specs/020-store-read-snapshots) ----------
// With watchStore() on, a shared read of a folder can reuse the folder's last records without a stat per file.
// A snapshot is reused only while the folder's watcher is healthy and reported nothing since the read started,
// the folder's mtime and the audit log's size and mtime are unchanged (SpecCraft writes rename into the folder and
// append to the log), and it is younger than maxAgeMs, which bounds how long a missed watcher event can hide an
// in-place edit.
const DEFAULT_SNAPSHOT_MAX_AGE_MS = 5000;
// `.spec` directory -> { maxAgeMs, watchImpl, folders: Map<folder, { watcher, generation, healthy }> }
const WATCHED = new Map();
// folder -> { kind, state, generation, takenAt, records, stats, folderMtimeMs, auditSize, auditMtimeMs }
const FOLDER_SNAPSHOTS = new Map();

function folderState(watched, directory) {
  const known = watched.folders.get(directory);
  if (known) return known;
  let watcher;
  try {
    watcher = watched.watchImpl(directory, { persistent: false });
  } catch (error) {
    // Not created yet: watch it on a later read. Anything else: read this folder file by file.
    if (error.code === "ENOENT") return null;
    const state = { watcher: null, generation: 0, healthy: false };
    watched.folders.set(directory, state);
    return state;
  }
  const state = { watcher, generation: 0, healthy: true };
  watcher.on("change", () => { state.generation += 1; });
  watcher.on("error", () => {
    state.healthy = false;
    try { watcher.close(); } catch { /* already closed */ }
  });
  watched.folders.set(directory, state);
  return state;
}

function closeWatch(specDir) {
  const watched = WATCHED.get(specDir);
  if (!watched) return;
  WATCHED.delete(specDir);
  for (const state of watched.folders.values()) {
    try { state.watcher?.close(); } catch { /* already closed */ }
  }
  for (const directory of [...FOLDER_SNAPSHOTS.keys()]) {
    if (directory.startsWith(specDir + sep)) FOLDER_SNAPSHOTS.delete(directory);
  }
}

// For `speccraft mcp` and `speccraft serve`: watch the store folders of `root` so shared reads can use snapshots.
// Returns { close() }. Processes that never call it keep the per-file check on every read.
export function watchStore(root, { maxAgeMs = DEFAULT_SNAPSHOT_MAX_AGE_MS, watchImpl = watch } = {}) {
  if (typeof root !== "string" || !isAbsolute(root)) throw new TypeError("watchStore requires an absolute root path");
  if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) throw new RangeError("maxAgeMs must be a number >= 0");
  const specDir = join(root, ".spec");
  closeWatch(specDir);
  const watched = { maxAgeMs, watchImpl, folders: new Map() };
  WATCHED.set(specDir, watched);
  for (const directory of [...ITEM_TYPES.map((type) => join(specDir, "items", type)), join(specDir, "links"), join(specDir, "changesets")]) {
    folderState(watched, directory);
  }
  return { close: () => { if (WATCHED.get(specDir) === watched) closeWatch(specDir); } };
}

const CACHE_STATS = { hits: 0, misses: 0, snapshotHits: 0 };

// Test hooks: drop every cached record, hash and folder snapshot; read the hit and miss counts.
export function clearRecordCache() {
  RECORD_CACHE.clear();
  HASH_CACHE.clear();
  FOLDER_SNAPSHOTS.clear();
  CACHE_STATS.hits = 0;
  CACHE_STATS.misses = 0;
  CACHE_STATS.snapshotHits = 0;
}

export function recordCacheStats() {
  return { ...CACHE_STATS, records: RECORD_CACHE.size, hashes: HASH_CACHE.size };
}

async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function listJsonFiles(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function mapLimit(values, limit, fn) {
  const results = new Array(values.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next;
      next += 1;
      results[index] = await fn(values[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function walkFiles(directory, prefix, found) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return found;
    throw error;
  }
  for (const entry of entries) {
    const relativePath = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await walkFiles(join(directory, entry.name), relativePath, found);
    else if (entry.isFile()) found.push(relativePath);
  }
  return found;
}

function normalizeGitignoreEntry(line) {
  return line.trim().replace(/^\//, "").replace(/\/+$/, "");
}

function auditDigest(value) {
  return sha256Hex(JSON.stringify(value));
}

export function createSpecStore({ root, clock = () => new Date(), lockStaleMs, lockTimeoutMs } = {}) {
  if (typeof root !== "string" || !isAbsolute(root)) throw new TypeError("createSpecStore requires an absolute root path");

  const specDir = join(root, ".spec");
  const paths = Object.freeze({
    root,
    specDir,
    projectFile: join(specDir, "project.json"),
    itemsDir: join(specDir, "items"),
    linksDir: join(specDir, "links"),
    changesetsDir: join(specDir, "changesets"),
    auditFile: join(specDir, "audit.jsonl"),
    cacheDir: join(specDir, ".cache"),
    lockFile: join(specDir, ".lock")
  });
  const gitignoreFile = join(root, ".gitignore");
  const rel = (absolute) => relative(root, absolute).split(sep).join("/");
  const lockOptions = { lockPath: paths.lockFile };
  if (lockStaleMs !== undefined) lockOptions.lockStaleMs = lockStaleMs;
  if (lockTimeoutMs !== undefined) lockOptions.lockTimeoutMs = lockTimeoutMs;
  const lock = new FileJobQueue(paths.projectFile, lockOptions);
  const auditLog = new DurableAuditLog(paths.auditFile);

  const corrupt = (absolute, reason, extra = {}) =>
    new SpecError("STORE_CORRUPT", `Store file ${rel(absolute)} is corrupt: ${reason}`, { path: rel(absolute), reason, ...extra });

  async function isInitialized() {
    return exists(paths.projectFile);
  }

  async function requireInitialized() {
    if (!(await isInitialized())) {
      throw new SpecError("STORE_NOT_INITIALIZED", "No SpecCraft store here; run init first", { root });
    }
  }

  // A stored file that fails its schema is corruption, not a caller validation error (FR-010).
  function validateStored(absolute, value, validate) {
    try {
      return validate(value);
    } catch (error) {
      if (error instanceof SpecError && error.code === "VALIDATION_FAILED") {
        throw corrupt(absolute, "schema", { fields: error.details.fields });
      }
      throw error;
    }
  }

  // ---------- project ----------

  async function readProject() {
    const text = await readOptional(paths.projectFile);
    if (text === null) throw new SpecError("STORE_NOT_INITIALIZED", "No SpecCraft store here; run init first", { root });
    const project = parseStoredJson(text, rel(paths.projectFile));
    if (isObject(project) && project.schemaVersion !== SCHEMA_VERSION && Number.isInteger(project.schemaVersion)) {
      throw corrupt(paths.projectFile, `unsupported schemaVersion ${project.schemaVersion}`);
    }
    return validateStored(paths.projectFile, project, validateProject);
  }

  async function writeProject(project) {
    validateProject(project);
    await persistAtomically(paths.projectFile, stableStringify(project));
    return project;
  }

  async function seedCounters() {
    const counters = Object.fromEntries(Object.values(PREFIXES).map((prefix) => [prefix, 0]));
    const files = [
      ...(await walkFiles(paths.itemsDir, "items", [])),
      ...(await walkFiles(paths.linksDir, "links", [])),
      ...(await walkFiles(paths.changesetsDir, "changesets", []))
    ];
    for (const file of files) {
      const parsed = parseId(basename(file, ".json"));
      if (parsed && parsed.n > counters[parsed.prefix]) counters[parsed.prefix] = parsed.n;
    }
    return counters;
  }

  async function updateGitignore() {
    const current = await readOptional(gitignoreFile);
    const text = current ?? "";
    const present = new Set(text.split(/\r?\n/).map(normalizeGitignoreEntry));
    const missing = GITIGNORE_ENTRIES.filter((entry) => !present.has(normalizeGitignoreEntry(entry)));
    if (missing.length === 0) return false;
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const separator = text.length === 0 || text.endsWith("\n") ? "" : eol;
    await persistAtomically(gitignoreFile, `${text}${separator}${missing.join(eol)}${eol}`);
    return true;
  }

  async function init({ name } = {}) {
    const projectName = name ?? basename(root);
    if (typeof projectName !== "string" || projectName.trim().length < 1 || projectName.length > 100) {
      throw new SpecError("VALIDATION_FAILED", "Project name must be 1-100 characters", {
        fields: [{ path: "name", rule: "maxLength", message: "must be 1-100 characters" }]
      });
    }
    return withLock(async () => {
      const writes = [];
      let created = false;
      let project;
      for (const directory of [paths.itemsDir, paths.linksDir, paths.changesetsDir, paths.cacheDir]) {
        if (!(await exists(directory))) {
          await mkdir(directory, { recursive: true });
          writes.push(`${rel(directory)}/`);
        }
      }
      if (await isInitialized()) {
        project = await readProject();
      } else {
        // Existing item files (e.g. a checkout without project.json) seed the counters so IDs are never reused.
        project = {
          schemaVersion: SCHEMA_VERSION,
          name: projectName,
          createdAt: clock().toISOString(),
          counters: await seedCounters(),
          settings: defaultProjectSettings()
        };
        await writeProject(project);
        writes.push(rel(paths.projectFile));
        created = true;
      }
      if (!(await exists(paths.auditFile))) {
        await writeFile(paths.auditFile, "", { encoding: "utf8", flag: "wx" });
        writes.push(rel(paths.auditFile));
      }
      if (await updateGitignore()) writes.push(".gitignore");
      return { created, project, writes };
    });
  }

  async function nextId(prefix) {
    if (!Object.values(PREFIXES).includes(prefix)) {
      throw new SpecError("VALIDATION_FAILED", `Unknown ID prefix ${prefix}`, {
        fields: [{ path: "prefix", rule: "enum", message: "must be a known ID prefix" }]
      });
    }
    const project = await readProject();
    const n = project.counters[prefix] + 1;
    await writeProject({ ...project, counters: { ...project.counters, [prefix]: n } });
    return formatId(prefix, n);
  }

  // ---------- shared record helpers ----------

  function requireId(id, allowed, label) {
    const parsed = parseId(id);
    if (!parsed || !allowed(parsed)) {
      throw new SpecError("VALIDATION_FAILED", `Invalid ${label} ID`, {
        fields: [{ path: "id", rule: "pattern", message: `must be a ${label} ID` }]
      });
    }
    return parsed;
  }

  const isItemPrefix = (parsed) => parsed.prefix !== "LINK" && parsed.prefix !== "CS";
  const itemPath = (parsed, id) => join(paths.itemsDir, parsed.type, `${id}.json`);

  function checkIdentity(absolute, value, id, folderType) {
    if (!isObject(value) || value.id !== id) throw corrupt(absolute, "id mismatch");
    if (folderType && value.type !== folderType) throw corrupt(absolute, "type folder mismatch");
  }

  async function readRecord(absolute, id, validate, folderType, shared = false, seen = null) {
    let info;
    try {
      info = await stat(absolute);
      seen?.set(absolute, info);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    // The validator and folder are part of the key, so a file is never reused under other rules.
    const kind = `${validate.name}:${folderType ?? ""}`;
    const cached = RECORD_CACHE.get(absolute);
    // Records are plain JSON; parsing the kept text gives each caller its own copy and is faster than structuredClone.
    if (cached && cached.kind === kind && sameFile(cached, info)) {
      CACHE_STATS.hits += 1;
      return shared ? sharedRecord(cached) : JSON.parse(cached.json);
    }
    CACHE_STATS.misses += 1;
    const text = await readOptional(absolute);
    if (text === null) return null;
    const value = parseStoredJson(text, rel(absolute));
    checkIdentity(absolute, value, id, folderType);
    const valid = validateStored(absolute, value, validate);
    // Stat was taken before the read: if the file changed in between, the next stat differs and it is read again.
    const entry = rememberRecord(absolute, info, kind, valid);
    return shared ? sharedRecord(entry) : valid;
  }

  function requireExpectedVersion(expectedVersion) {
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      throw new SpecError("VALIDATION_FAILED", "expectedVersion must be an integer >= 0", {
        fields: [{ path: "expectedVersion", rule: "min", message: "must be an integer >= 0" }]
      });
    }
  }

  async function writeRecord({ value, expectedVersion, validate, pathFor, read, label }) {
    requireExpectedVersion(expectedVersion);
    if (!isObject(value)) {
      throw new SpecError("VALIDATION_FAILED", `${label} must be an object`, {
        fields: [{ path: "", rule: "type", message: "must be an object" }]
      });
    }
    const candidate = { ...value, version: expectedVersion + 1 };
    validate(candidate);
    await requireInitialized();
    const current = await read(candidate.id);
    const currentVersion = current?.version ?? 0;
    if (currentVersion !== expectedVersion) {
      throw new SpecError("VERSION_CONFLICT", `${candidate.id} is at version ${currentVersion}, not ${expectedVersion}`, {
        id: candidate.id, expectedVersion, currentVersion
      });
    }
    const text = stableStringify(candidate);
    const path = pathFor(candidate.id);
    await persistAtomically(path, text);
    FOLDER_SNAPSHOTS.delete(dirname(path));
    await rememberWritten(path, text, validate, validate === validateItem ? candidate.type : undefined);
    return JSON.parse(text);
  }

  // Keeps the record just written in the read cache, so the next list does not open it again. Writes run under
  // the store lock; the size check skips caching if anything else replaced the file in the meantime.
  async function rememberWritten(path, text, validate, folderType) {
    try {
      const info = await stat(path);
      if (info.size !== Buffer.byteLength(text, "utf8")) return;
      rememberRecord(path, info, `${validate.name}:${folderType ?? ""}`, validate(JSON.parse(text)));
      // stableStringify writes LF only, so this equals the hash revision() computes from the file.
      const hash = sha256Hex(Buffer.from(text, "utf8"));
      if (HASH_CACHE.size >= RECORD_CACHE_LIMIT) HASH_CACHE.delete(HASH_CACHE.keys().next().value);
      HASH_CACHE.set(path, { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino, hash });
    } catch {
      // The cache is an optimisation; a failed stat only means the next read opens the file.
    }
  }

  // ---------- items ----------

  async function findItem(id) {
    const parsed = requireId(id, isItemPrefix, "item");
    await requireInitialized();
    return readRecord(itemPath(parsed, id), id, validateItem, parsed.type);
  }

  async function readItem(id) {
    const item = await findItem(id);
    if (!item) throw new SpecError("NOT_FOUND", `No item ${id}`, { id });
    return item;
  }

  // The folder's mtime and the audit log's size and mtime, checked before a snapshot is reused; null when the
  // folder does not exist.
  async function folderSentinel(directory) {
    try {
      const folder = await stat(directory);
      const audit = await stat(paths.auditFile).catch((error) => {
        if (error.code === "ENOENT") return { size: -1, mtimeMs: -1 };
        throw error;
      });
      return { folderMtimeMs: folder.mtimeMs, auditSize: audit.size, auditMtimeMs: audit.mtimeMs };
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  // The ID a record file name stands for; throws STORE_CORRUPT for a name no record may have in this folder.
  function checkRecordName(absolute, name, prefixCheck, folderType) {
    const id = name.slice(0, -".json".length);
    const parsed = parseId(id);
    if (!parsed || !prefixCheck(parsed)) throw corrupt(absolute, "invalid file name");
    if (folderType && parsed.type !== folderType) throw corrupt(absolute, "type folder mismatch");
    return id;
  }

  async function readFolder(directory, prefixCheck, validate, folderType, shared = false, seen = null) {
    const kind = `${validate.name}:${folderType ?? ""}`;
    const watched = shared ? WATCHED.get(specDir) : undefined;
    const state = watched ? folderState(watched, directory) : null;
    const sentinel = state?.healthy ? await folderSentinel(directory) : null;
    if (sentinel) {
      const snapshot = FOLDER_SNAPSHOTS.get(directory);
      if (snapshot && snapshot.kind === kind && snapshot.state === state && snapshot.generation === state.generation &&
          Date.now() - snapshot.takenAt < watched.maxAgeMs && snapshot.folderMtimeMs === sentinel.folderMtimeMs &&
          snapshot.auditSize === sentinel.auditSize && snapshot.auditMtimeMs === sentinel.auditMtimeMs) {
        CACHE_STATS.snapshotHits += 1;
        if (seen) for (const [path, info] of snapshot.stats) seen.set(path, info);
        return [...snapshot.records];
      }
    }
    // Noted before the read: a watcher event during the read leaves the stored snapshot stale at once.
    const generation = state?.generation;
    const takenAt = Date.now();
    const collected = sentinel ? new Map() : seen;
    const names = await listJsonFiles(directory);
    // String concatenation, not join(): the names come from readdir, and join() cost ~15% of a warm 30k-file scan.
    const base = directory.endsWith(sep) ? directory : directory + sep;
    const records = await mapLimit(names, LIST_CONCURRENCY, async (name) => {
      const absolute = base + name;
      const id = checkRecordName(absolute, name, prefixCheck, folderType);
      return readRecord(absolute, id, validate, folderType, shared, collected);
    });
    if (sentinel) {
      FOLDER_SNAPSHOTS.set(directory, { kind, state, generation, takenAt, records, stats: collected, ...sentinel });
      if (seen) for (const [path, info] of collected) seen.set(path, info);
      return [...records];
    }
    return records;
  }

  // { shared: true } returns frozen records shared with other readers (see sharedRecord); for read-only callers.
  // { stats: Map } collects each file's stat, so revision({ stats }) can describe the same file states without a
  // second stat per file (impact and context read every record and the revision in one call).
  function requireItemType(type) {
    if (type !== undefined && !ITEM_TYPES.includes(type)) {
      throw new SpecError("VALIDATION_FAILED", `Unknown item type ${type}`, {
        fields: [{ path: "type", rule: "enum", message: "must be a known item type" }]
      });
    }
  }

  // Item IDs from the file names alone, with listItems' name checks; reads no record (specs/022-paged-item-listing).
  async function listItemIds({ type } = {}) {
    requireItemType(type);
    await requireInitialized();
    const ids = [];
    for (const folder of (type ? [type] : [...ITEM_TYPES]).sort()) {
      const directory = join(paths.itemsDir, folder);
      for (const name of await listJsonFiles(directory)) ids.push(checkRecordName(join(directory, name), name, isItemPrefix, folder));
    }
    return ids;
  }

  async function listItems({ type, status, source, tag } = {}, { shared = false, stats = null } = {}) {
    requireItemType(type);
    await requireInitialized();
    const folders = (type ? [type] : [...ITEM_TYPES]).sort();
    const items = [];
    for (const folder of folders) {
      const records = await readFolder(join(paths.itemsDir, folder), isItemPrefix, validateItem, folder, shared, stats);
      records.sort((a, b) => compareIds(a.id, b.id));
      items.push(...records);
    }
    return items.filter((item) =>
      (status === undefined || item.status === status) &&
      (source === undefined || item.source === source) &&
      (tag === undefined || (item.tags ?? []).includes(tag)));
  }

  async function writeItem({ item, expectedVersion } = {}) {
    return writeRecord({
      value: item, expectedVersion, validate: validateItem, label: "Item",
      pathFor: (id) => itemPath(parseId(id), id),
      read: findItem
    });
  }

  // ---------- links ----------

  const isLink = (parsed) => parsed.prefix === "LINK";
  const linkPath = (id) => join(paths.linksDir, `${id}.json`);

  async function findLink(id) {
    requireId(id, isLink, "link");
    await requireInitialized();
    return readRecord(linkPath(id), id, validateLink);
  }

  async function readLink(id) {
    const link = await findLink(id);
    if (!link) throw new SpecError("NOT_FOUND", `No link ${id}`, { id });
    return link;
  }

  async function listLinks({ from, to, type, status } = {}, { shared = false, stats = null } = {}) {
    await requireInitialized();
    const links = await readFolder(paths.linksDir, isLink, validateLink, undefined, shared, stats);
    return links
      .filter((link) =>
        (from === undefined || link.from === from) &&
        (to === undefined || link.to === to) &&
        (type === undefined || link.type === type) &&
        (status === undefined || link.status === status))
      .sort((a, b) => compareIds(a.id, b.id));
  }

  async function writeLink({ link, expectedVersion } = {}) {
    return writeRecord({ value: link, expectedVersion, validate: validateLink, label: "Link", pathFor: linkPath, read: findLink });
  }

  async function removeLink(id) {
    const link = await readLink(id);
    await rm(linkPath(id));
    FOLDER_SNAPSHOTS.delete(paths.linksDir);
    return link;
  }

  // ---------- change sets ----------

  const isChangeset = (parsed) => parsed.prefix === "CS";
  const changesetPath = (id) => join(paths.changesetsDir, `${id}.json`);

  async function findChangeset(id) {
    requireId(id, isChangeset, "change set");
    await requireInitialized();
    return readRecord(changesetPath(id), id, validateChangeset);
  }

  async function readChangeset(id) {
    const changeset = await findChangeset(id);
    if (!changeset) throw new SpecError("NOT_FOUND", `No change set ${id}`, { id });
    return changeset;
  }

  async function listChangesets({ status } = {}, { shared = false, stats = null } = {}) {
    await requireInitialized();
    const changesets = await readFolder(paths.changesetsDir, isChangeset, validateChangeset, undefined, shared, stats);
    return changesets
      .filter((changeset) => status === undefined || changeset.status === status)
      .sort((a, b) => compareIds(a.id, b.id));
  }

  async function writeChangeset({ changeset, expectedVersion } = {}) {
    return writeRecord({
      value: changeset, expectedVersion, validate: validateChangeset, label: "Change set",
      pathFor: changesetPath, read: findChangeset
    });
  }

  // ---------- audit ----------

  async function parseAuditLines() {
    const text = (await readOptional(paths.auditFile)) ?? "";
    const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
    const records = [];
    lines.forEach((line, index) => {
      if (line.trim() === "") return;
      try {
        records.push({ line: index + 1, record: JSON.parse(line) });
      } catch {
        records.push({ line: index + 1, record: undefined });
      }
    });
    return records;
  }

  async function appendAudit(entry) {
    await requireInitialized();
    if (!isObject(entry)) {
      throw new SpecError("VALIDATION_FAILED", "Audit entry must be an object", {
        fields: [{ path: "", rule: "type", message: "must be an object" }]
      });
    }
    const fields = { ...entry };
    for (const key of AUDIT_CHAIN_FIELDS) delete fields[key];
    return auditLog.append(fields);
  }

  async function readAudit({ since, target, limit = 100 } = {}) {
    await requireInitialized();
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new SpecError("VALIDATION_FAILED", "limit must be an integer from 1 to 1000", {
        fields: [{ path: "limit", rule: "max", message: "must be from 1 to 1000" }]
      });
    }
    if (since !== undefined && (!Number.isInteger(since) || since < 0)) {
      throw new SpecError("VALIDATION_FAILED", "since must be a sequence number", {
        fields: [{ path: "since", rule: "min", message: "must be an integer >= 0" }]
      });
    }
    const result = [];
    for (const { line, record } of await parseAuditLines()) {
      if (!isObject(record)) throw corrupt(paths.auditFile, `invalid json at line ${line}`);
      if (since !== undefined && !(record.sequence > since)) continue;
      if (target !== undefined && record.target !== target) continue;
      result.push(record);
      if (result.length >= limit) break;
    }
    return result;
  }

  async function verifyAudit() {
    await requireInitialized();
    const entries = await parseAuditLines();
    let previousHash = null;
    for (const [index, { record }] of entries.entries()) {
      const position = index + 1;
      if (!isObject(record)) return { ok: false, brokenAt: position, reason: "invalid json" };
      const brokenAt = Number.isInteger(record.sequence) ? record.sequence : position;
      if (record.previousHash !== previousHash) return { ok: false, brokenAt, reason: "previousHash mismatch" };
      const { hash, ...withoutHash } = record;
      if (auditDigest(withoutHash) !== hash) return { ok: false, brokenAt, reason: "hash mismatch" };
      if (record.sequence !== position) return { ok: false, brokenAt, reason: "sequence mismatch" };
      previousHash = hash;
    }
    return { ok: true, records: entries.length };
  }

  // ---------- cache ----------

  function requireCacheName(name) {
    if (typeof name !== "string" || !CACHE_NAME_PATTERN.test(name)) {
      throw new SpecError("VALIDATION_FAILED", "Invalid cache file name", {
        fields: [{ path: "name", rule: "pattern", message: "must match ^[a-z0-9-]+\\.json$" }]
      });
    }
    return join(paths.cacheDir, name);
  }

  async function readCache(name) {
    const absolute = requireCacheName(name);
    await requireInitialized();
    const text = await readOptional(absolute);
    return text === null ? null : parseStoredJson(text, rel(absolute));
  }

  async function writeCache(name, value) {
    const absolute = requireCacheName(name);
    await requireInitialized();
    await persistAtomically(absolute, stableStringify(value));
    return value;
  }

  // ---------- revision ----------

  // stats: optional Map from list*({}, { stats }) of the same call; files it holds are not stat'ed again.
  async function revision({ stats = null } = {}) {
    await readProject();
    const files = [
      "project.json",
      ...(await walkFiles(paths.itemsDir, "items", [])),
      ...(await walkFiles(paths.linksDir, "links", [])),
      ...(await walkFiles(paths.changesetsDir, "changesets", []))
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const lines = await mapLimit(files, LIST_CONCURRENCY, async (file) => {
      const absolute = specDir + sep + file.split("/").join(sep);
      // Same reuse rule as the record cache: an unchanged size, mtime, ctime and inode keep the hash.
      const info = stats?.get(absolute) ?? await stat(absolute);
      const cached = HASH_CACHE.get(absolute);
      if (cached && sameFile(cached, info)) return `${file}\t${cached.hash}\n`;
      const bytes = await readFile(absolute);
      const normalized = Buffer.from(bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
      const hash = sha256Hex(normalized);
      if (HASH_CACHE.size >= RECORD_CACHE_LIMIT) HASH_CACHE.delete(HASH_CACHE.keys().next().value);
      HASH_CACHE.set(absolute, { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino, hash });
      return `${file}\t${hash}\n`;
    });
    return `sha256:${sha256Hex(lines.join(""))}`;
  }

  // ---------- lock ----------

  async function withLock(fn) {
    let started = false;
    try {
      return await lock.withLock(() => {
        started = true;
        return fn();
      });
    } catch (error) {
      if (!started && error instanceof Error && /Timed out waiting/.test(error.message)) {
        throw new SpecError("INTERNAL", "Timed out waiting for the store lock", { reason: "lock timeout" });
      }
      throw error;
    }
  }

  return {
    paths,
    isInitialized,
    init,
    readProject,
    writeProject,
    nextId,
    readItem,
    listItemIds,
    listItems,
    writeItem,
    readLink,
    listLinks,
    writeLink,
    removeLink,
    readChangeset,
    listChangesets,
    writeChangeset,
    appendAudit,
    readAudit,
    verifyAudit,
    readCache,
    writeCache,
    revision,
    withLock
  };
}
