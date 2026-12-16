// A small JSON Schema subset for MCP tool input (specs/011-mcp-http-adapters plan, "json-schema-lite").
// Supports type, properties, required, additionalProperties: false, enum, pattern, minLength, maxLength,
// minimum, maximum, items, minItems and maxItems. Other keywords are ignored; $ref is not resolved.

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function typeMatches(type, value) {
  switch (type) {
    case "object": return isPlainObject(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "null": return value === null;
    default: return true;
  }
}

const escapePointer = (key) => String(key).replace(/~/g, "~0").replace(/\//g, "~1");

function check(schema, value, pointer, errors) {
  if (!isPlainObject(schema)) return;
  const at = pointer || "/";
  if (schema.type !== undefined && !typeMatches(schema.type, value)) {
    errors.push(`${at}: must be ${schema.type === "integer" || schema.type === "array" || schema.type === "object" ? "an" : "a"} ${schema.type}`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${at}: must be one of ${schema.enum.join(", ")}`);
  }
  if (typeof value === "string") {
    // Length in code points, so a surrogate pair counts as one character.
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) errors.push(`${at}: must have at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && length > schema.maxLength) errors.push(`${at}: must have at most ${schema.maxLength} characters`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) {
      errors.push(`${at}: does not match pattern ${schema.pattern}`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: must be at most ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: must have at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: must have at most ${schema.maxItems} items`);
    if (isPlainObject(schema.items)) {
      value.forEach((entry, index) => check(schema.items, entry, `${pointer}/${index}`, errors));
    }
  }
  if (isPlainObject(value)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    // Errors follow property order in the schema, then unknown keys in input order.
    for (const [key, propertySchema] of Object.entries(properties)) {
      const path = `${pointer}/${escapePointer(key)}`;
      if (Object.hasOwn(value, key) && value[key] !== undefined) check(propertySchema, value[key], path, errors);
      else if (Array.isArray(schema.required) && schema.required.includes(key)) errors.push(`${path}: is required`);
    }
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(properties, key) && !Object.hasOwn(value, key)) errors.push(`${pointer}/${escapePointer(key)}: is required`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) errors.push(`${pointer}/${escapePointer(key)}: is not allowed`);
      }
    }
  }
}

// Returns a list of "<json-pointer>: <reason>" strings; an empty list means the value is valid.
export function validateAgainstSchema(schema, value) {
  const errors = [];
  check(schema, value, "", errors);
  return errors;
}
