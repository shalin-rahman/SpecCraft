// Byte-stable JSON for files under `.spec/`: sorted keys, 2-space indent, LF, one trailing newline.
import { SpecError } from "./spec-errors.js";

function normalize(value, seen, path) {
  if (value === null) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`Cannot serialize non-finite number at ${path}`);
      return value;
    case "bigint":
    case "function":
    case "symbol":
      throw new TypeError(`Cannot serialize ${typeof value} at ${path}`);
    case "undefined":
      return undefined;
    default:
      break;
  }
  if (seen.has(value)) throw new TypeError(`Cannot serialize a cycle at ${path}`);
  seen.add(value);
  try {
    if (typeof value.toJSON === "function") return normalize(value.toJSON(), seen, path);
    if (Array.isArray(value)) {
      return value.map((entry, index) => {
        const normalized = normalize(entry, seen, `${path}[${index}]`);
        return normalized === undefined ? null : normalized;
      });
    }
    const result = {};
    for (const key of Object.keys(value).sort()) {
      const normalized = normalize(value[key], seen, `${path}.${key}`);
      if (normalized !== undefined) result[key] = normalized;
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

export function stableStringify(value) {
  const normalized = normalize(value, new Set(), "$");
  if (normalized === undefined) throw new TypeError("Cannot serialize undefined");
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

// Same key order as stableStringify, without whitespace or trailing newline (MCP tool text, spec 011 FR-005).
export function stableStringifyCompact(value) {
  const normalized = normalize(value, new Set(), "$");
  if (normalized === undefined) throw new TypeError("Cannot serialize undefined");
  return JSON.stringify(normalized);
}

export function parseStoredJson(text, relativePath) {
  const cleaned = String(text).replace(/^﻿/, "").replace(/\r\n/g, "\n");
  try {
    return JSON.parse(cleaned);
  } catch {
    // The parser message can quote file content, so it is not passed on.
    throw new SpecError("STORE_CORRUPT", `Invalid JSON in ${relativePath}`, {
      path: relativePath,
      reason: "invalid json"
    });
  }
}
