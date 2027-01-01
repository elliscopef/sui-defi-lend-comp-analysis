/** Finite number from a number or numeric string. Null, "", NaN, Infinity, and "NaN" are rejected. */
export function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function parseNonNegativeNumber(value: unknown): number | null {
  const parsed = parseFiniteNumber(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

export type FieldKind = "usd" | "native" | "token" | "price" | "count" | "pct" | "ratio" | "flow";

export const FIELD_BOUNDS: Record<FieldKind, { min: number; max: number; exclusiveMin?: boolean }> = {
  usd: { min: 0, max: 1e12 },
  native: { min: 0, max: 1e18 },
  token: { min: 0, max: 1e12 },
  price: { min: 0, max: 1e7, exclusiveMin: true },
  count: { min: 0, max: 1e12 },
  pct: { min: -1000, max: 1000 },
  ratio: { min: 0, max: 1e6 },
  flow: { min: -1e12, max: 1e12 },
};

/** Strict field parse: no coercion of null, "", NaN, Infinity, or out-of-range values. */
export function parseField(value: unknown, kind: FieldKind): number | null {
  const parsed = parseFiniteNumber(value);
  if (parsed === null) return null;
  const bound = FIELD_BOUNDS[kind];
  if (bound.exclusiveMin ? parsed <= bound.min : parsed < bound.min) return null;
  if (parsed >= bound.max) return null;
  return parsed;
}

export function fieldIsValid(value: unknown, kind: FieldKind): boolean {
  return parseField(value, kind) !== null;
}
