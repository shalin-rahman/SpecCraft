// Node version gate for bin/speccraft.js (spec 019, decision D-25). Keep this file free of
// newer syntax and imports so it can run and report on old Node versions.
export const MIN_NODE_MAJOR = 22;

// Returns null when `version` (e.g. "22.0.0") is supported, else the message to print.
export function checkNodeVersion(version) {
  const major = Number(String(version).replace(/^v/, "").split(".")[0]);
  if (Number.isInteger(major) && major >= MIN_NODE_MAJOR) return null;
  return `SpecCraft needs Node.js ${MIN_NODE_MAJOR} or later. You have ${version}.`;
}
