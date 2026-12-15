// Resolve a caller-supplied path inside a root, with lexical and realpath checks (specs/009-item-lifecycle plan).
// Same logic as repositoryPath in src/platform-http.js; spec 011 switches the HTTP server to this module.
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { SpecError } from "./spec-errors.js";

function escapes(rel) {
  return isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
}

async function nearestRealPath(absolute) {
  let current = absolute;
  while (true) {
    try {
      return { real: await realpath(current), exists: current === absolute };
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

export async function resolveInsideRoot(root, input, { mustExist = false } = {}) {
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) {
    throw new SpecError("VALIDATION_FAILED", "Path must be a non-empty string without NUL", {
      fields: [{ path: "path", rule: "pattern", message: "must be a non-empty path without NUL" }]
    });
  }
  const base = resolve(root);
  const absolute = resolve(base, input);
  if (escapes(relative(base, absolute))) {
    throw new SpecError("PATH_OUTSIDE_ROOT", "Path is outside the repository root", { path: input });
  }
  const realRoot = await realpath(base);
  const { real, exists } = await nearestRealPath(absolute);
  if (!exists && mustExist) throw new SpecError("NOT_FOUND", `No file ${input}`, { path: input });
  if (escapes(relative(realRoot, real))) {
    throw new SpecError("PATH_OUTSIDE_ROOT", "Path is outside the repository root", { path: input });
  }
  return { absolute, relative: relative(base, absolute).split(sep).join("/") };
}
