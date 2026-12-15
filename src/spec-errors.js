// Shared error codes for the `.spec/` store, service, CLI and adapters (product scope §6.8).

export const ERROR_CODES = Object.freeze({
  VALIDATION_FAILED: Object.freeze({ http: 400, exit: 2 }),
  PATH_OUTSIDE_ROOT: Object.freeze({ http: 400, exit: 2 }),
  AUTH_REQUIRED: Object.freeze({ http: 401, exit: 1 }),
  PERMISSION_DENIED: Object.freeze({ http: 403, exit: 5 }),
  HUMAN_APPROVAL_REQUIRED: Object.freeze({ http: 403, exit: 5 }),
  SELF_REVIEW_FORBIDDEN: Object.freeze({ http: 403, exit: 5 }),
  NOT_FOUND: Object.freeze({ http: 404, exit: 3 }),
  VERSION_CONFLICT: Object.freeze({ http: 409, exit: 4 }),
  INVALID_TRANSITION: Object.freeze({ http: 409, exit: 4 }),
  IDEMPOTENCY_MISMATCH: Object.freeze({ http: 409, exit: 4 }),
  STORE_NOT_INITIALIZED: Object.freeze({ http: 409, exit: 6 }),
  PAYLOAD_TOO_LARGE: Object.freeze({ http: 413, exit: 2 }),
  EVIDENCE_REQUIRED: Object.freeze({ http: 422, exit: 2 }),
  RATIONALE_REQUIRED: Object.freeze({ http: 422, exit: 2 }),
  BUDGET_TOO_SMALL: Object.freeze({ http: 422, exit: 2 }),
  RATE_LIMITED: Object.freeze({ http: 429, exit: 1 }),
  STORE_CORRUPT: Object.freeze({ http: 500, exit: 7 }),
  PROVIDER_UNAVAILABLE: Object.freeze({ http: 503, exit: 8 }),
  INTERNAL: Object.freeze({ http: 500, exit: 1 })
});

export const FINDINGS_EXIT_CODE = 10;

export class SpecError extends Error {
  constructor(code, message, details = {}) {
    if (!Object.hasOwn(ERROR_CODES, code)) throw new TypeError(`Unknown SpecError code: ${code}`);
    super(message);
    this.name = "SpecError";
    this.code = code;
    this.details = details ?? {};
    this.httpStatus = ERROR_CODES[code].http;
    this.exitCode = ERROR_CODES[code].exit;
  }

  toJSON() {
    return { code: this.code, message: this.message, details: this.details };
  }
}

export function isSpecError(value) {
  return value instanceof SpecError;
}

export function toErrorEnvelope(error) {
  if (isSpecError(error)) return { error: error.toJSON() };
  return { error: { code: "INTERNAL", message: "Internal error", details: {} } };
}
