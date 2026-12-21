import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

const ignoredDirectories = new Set([".git", "node_modules", "dist", "build", "coverage", ".venv"]);
const ignoredFiles = new Set([".env", ".env.local", ".env.production", "id_rsa", "id_ed25519"]);
const supportedExtensions = new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".py"]);

// Defaults for `project.json` `settings.scan` (specs/016-impact-incremental-sync FR-008).
export const DEFAULT_SCAN_SETTINGS = Object.freeze({ maxFiles: 10_000, maxFileBytes: 512_000 });

function ensureRepositoryRoot(root) {
  const resolved = resolve(root);
  if (!resolved || resolved === parsePathRoot(resolved)) {
    throw new Error("A non-root repository path is required");
  }
  return resolved;
}

function parsePathRoot(value) {
  const match = value.match(/^[A-Za-z]:\\|^\\\\[^\\]+\\[^\\]+\\/);
  return match ? match[0] : value;
}

function hash(content) {
  return createHash("sha256").update(content).digest("hex");
}

function languageFor(filePath) {
  const extension = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  if (extension === ".py") return "python";
  if ([".ts", ".tsx"].includes(extension)) return "typescript";
  return "javascript";
}

const isSupportedName = (name) => !ignoredFiles.has(name) && supportedExtensions.has(name.slice(name.lastIndexOf(".")).toLowerCase());
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Orders repository paths the way the walk visits them: segment by segment, each directory sorted by name.
export function compareWalkOrder(left, right) {
  const a = left.split("/");
  const b = right.split("/");
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return compareText(a[index], b[index]);
  }
  return a.length - b.length;
}

// The revision of a scan: one hash over `path:hash` of every file in walk order.
export function scanRevision(files) {
  return hash(files.map((file) => `${file.path}:${file.hash}`).join("\n"));
}

// `state.truncated` is set when a supported file is left out because the file cap was reached.
async function walk(root, current, files, state, limits) {
  if (files.length >= limits.maxFiles) {
    state.truncated = true;
    return;
  }
  let entries;
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw error;
  }
  entries.sort((left, right) => compareText(left.name, right.name));
  // Start the stats of this directory's supported files together and use them in walk order: one at a time they
  // cost a thread-pool round trip each (~1.4 s for 12,000 files, spec 019 benchmark). Each result is settled into
  // { metadata } or { error } so a stat that is never used (file cap reached) cannot become an unhandled rejection.
  const stats = new Map();
  for (const entry of entries) {
    if (ignoredDirectories.has(entry.name) || entry.isDirectory() || !entry.isFile() || !isSupportedName(entry.name)) continue;
    stats.set(entry, stat(join(current, entry.name)).then((metadata) => ({ metadata }), (error) => ({ error })));
  }
  for (const entry of entries) {
    if (ignoredDirectories.has(entry.name)) continue;
    const absolute = join(current, entry.name);
    if (entry.isDirectory()) {
      await walk(root, absolute, files, state, limits);
      continue;
    }
    if (!entry.isFile() || !isSupportedName(entry.name)) continue;
    if (files.length >= limits.maxFiles) {
      state.truncated = true;
      return;
    }
    const { metadata, error } = await stats.get(entry);
    if (error) throw error;
    if (metadata.size > limits.maxFileBytes) continue;
    files.push({
      path: relative(root, absolute).split(sep).join("/"),
      absolute,
      language: languageFor(entry.name),
      size: metadata.size,
      mtimeMs: metadata.mtimeMs
    });
  }
}

// One repository-relative `paths` entry: a supported file, or a directory walked like the root. Paths that do not
// exist, or that sit in an ignored directory, give nothing.
async function walkEntry(root, path, files, state, limits) {
  const segments = path.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => ignoredDirectories.has(segment))) return;
  const absolute = join(root, ...segments);
  let metadata;
  try {
    metadata = await stat(absolute);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw error;
  }
  if (metadata.isDirectory()) {
    await walk(root, absolute, files, state, limits);
    return;
  }
  if (!metadata.isFile() || !isSupportedName(segments.at(-1) ?? "")) return;
  if (files.length >= limits.maxFiles) {
    state.truncated = true;
    return;
  }
  if (metadata.size > limits.maxFileBytes) return;
  files.push({
    path: segments.join("/"),
    absolute,
    language: languageFor(absolute),
    size: metadata.size,
    mtimeMs: metadata.mtimeMs
  });
}

// The resolved repository root that walkSourceFiles reports, without walking.
export function repositoryRootOf(root) {
  return ensureRepositoryRoot(root);
}

// Lists the supported files under `root` (or under `paths`, repository-relative) without reading them.
// Callers check `paths` against the root first; this function only joins them.
export async function walkSourceFiles(root, {
  maxFiles = DEFAULT_SCAN_SETTINGS.maxFiles,
  maxFileBytes = DEFAULT_SCAN_SETTINGS.maxFileBytes,
  paths
} = {}) {
  const repositoryRoot = ensureRepositoryRoot(root);
  const limits = { maxFiles, maxFileBytes };
  const files = [];
  const state = { truncated: false };
  if (!paths || paths.length === 0) {
    await walk(repositoryRoot, repositoryRoot, files, state, limits);
    return { root: repositoryRoot, files, truncated: state.truncated };
  }
  const seen = new Map();
  for (const path of paths) {
    const found = [];
    await walkEntry(repositoryRoot, String(path).replaceAll("\\", "/"), found, state, { maxFiles: Infinity, maxFileBytes });
    for (const file of found) seen.set(file.path, file);
  }
  const sorted = [...seen.values()].sort((left, right) => compareWalkOrder(left.path, right.path));
  if (sorted.length > maxFiles) state.truncated = true;
  return { root: repositoryRoot, files: sorted.slice(0, maxFiles), truncated: state.truncated };
}

export async function scanRepository(root, options = {}) {
  const listing = await walkSourceFiles(root, options);
  const files = [];
  for (const entry of listing.files) {
    const content = await readFile(entry.absolute, "utf8");
    files.push({ path: entry.path, language: entry.language, bytes: entry.size, hash: hash(content), content });
  }
  return { root: listing.root, files, revision: scanRevision(files), truncated: listing.truncated };
}

export { hash };
