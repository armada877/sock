const MAX_KEYS = 24;
const MAX_LENGTH = 400;
const CUT_MARK = "+cut";
const TRUSTED_KEY = /^[a-z][a-z0-9_]{0,39}$/;

function valueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "string":
    case "number":
    case "boolean":
    case "object":
      return typeof value;
    default:
      return "other";
  }
}

export function trustedName(name: string): string {
  return TRUSTED_KEY.test(name) ? name : "?";
}

function describeKey(key: string, value: unknown): string {
  return `${trustedName(key)}:${valueType(value)}`;
}

export function inputShape(input: unknown): string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return valueType(input);
  const keys = Object.keys(input).sort();
  const parts = keys.slice(0, MAX_KEYS).map((key) => describeKey(key, (input as Record<string, unknown>)[key]));
  if (keys.length > MAX_KEYS) parts.push(`+${keys.length - MAX_KEYS}`);
  const shape = parts.join(",");
  return shape.length <= MAX_LENGTH ? shape : shape.slice(0, MAX_LENGTH - CUT_MARK.length) + CUT_MARK;
}
