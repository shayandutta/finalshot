/**
 * JSON.stringify with sorted object keys, so the same data always gives
 * the same string ({a:1,b:2} and {b:2,a:1} serialize identically).
 * We hash this string, so any difference in key order would break caching.
 *
 * Rules:
 * - object keys are sorted; keys whose value is undefined are dropped (like JSON)
 * - array order is kept (order is meaningful in arrays)
 * - NaN / Infinity, functions, symbols, bigint throw: they have no stable JSON form
 */
export function stableJson(value: unknown): string {
  return serialize(value, "$");
}

function serialize(value: unknown, path: string): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`stableJson: non-finite number at ${path}`);
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new TypeError(`stableJson: unsupported ${typeof value} at ${path}`);
  }

  if (Array.isArray(value)) {
    // undefined inside arrays becomes null, same as JSON.stringify
    const items = value.map((v, i) => (v === undefined ? "null" : serialize(v, `${path}[${i}]`)));
    return `[${items.join(",")}]`;
  }

  if (value instanceof Date) return JSON.stringify(value.toISOString());

  const obj = value as Record<string, unknown>;
  const parts = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${serialize(obj[k], `${path}.${k}`)}`);
  return `{${parts.join(",")}}`;
}
