// Package entry point: `import { createSpecService } from "speccraft"` (spec 019).
import { createRequire } from "node:module";

export { createSpecService } from "./spec-service.js";
export { SpecError, ERROR_CODES } from "./spec-errors.js";

export const version = createRequire(import.meta.url)("../package.json").version;
