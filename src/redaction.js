// Secret redaction for excerpts, snippets and other text the service returns (specs/009-item-lifecycle plan).

export const SECRET_LITERAL_PATTERN = /(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{35}|gh[pousr]_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|token\s*[:=]\s*["'][^"']+["'])/i;
export const REDACTED = "[REDACTED]";
export const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD/i;

const MIN_ENV_SECRET_LENGTH = 8;

export function redactSecrets(text, { env = process.env } = {}) {
  if (typeof text !== "string") return text;
  // A fresh global copy per call: a shared `g` regex keeps lastIndex between calls.
  let result = text.replace(new RegExp(SECRET_LITERAL_PATTERN.source, "gi"), REDACTED);
  for (const [name, value] of Object.entries(env ?? {})) {
    if (!SECRET_ENV_NAME.test(name) || typeof value !== "string" || value.length < MIN_ENV_SECRET_LENGTH) continue;
    result = result.split(value).join(REDACTED);
  }
  return result;
}
