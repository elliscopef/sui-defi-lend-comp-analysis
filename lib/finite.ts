/** Finite number from a number. Numeric strings are rejected in decision fields. */
export function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return null;
}

const DECIMAL_STRING = /^-?\d+(\.\d+)?$/;

/** Upstream APIs that publish integer or decimal strings. Decision validation still rejects strings. */
export function parseApiNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && DECIMAL_STRING.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Wormhole publishes volumes as decimal strings. Malformed strings stay rejected. */
export function parseWormholeDecimal(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !DECIMAL_STRING.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseNonNegativeNumber(value: unknown): number | null {
  const parsed = parseFiniteNumber(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

export type FieldKind = "usd" | "native" | "token" | "price" | "count" | "pct" | "ratio" | "flow" | "borrow";

export const FIELD_BOUNDS: Record<FieldKind, { min: number; max: number; exclusiveMin?: boolean; allowZero: boolean }> = {
  usd: { min: 0, max: 1e12, allowZero: false },
  native: { min: 0, max: 1e18, allowZero: false },
  // Live NAVI DEEP supply is about 2.37e11 tokens, only ~4.1x under the old 1e12 cap.
  token: { min: 0, max: 1e15, allowZero: false },
  price: { min: 0, max: 1e7, exclusiveMin: true, allowZero: false },
  count: { min: 0, max: 1e12, allowZero: true },
  pct: { min: -1000, max: 1000, allowZero: true },
  ratio: { min: 0, max: 1e6, allowZero: true },
  flow: { min: -1e12, max: 1e12, allowZero: true },
  borrow: { min: 0, max: 1e15, allowZero: true },
};

/** Strict field parse: numeric strings, null, "", NaN, Infinity, and out-of-range values are rejected. */
export function parseField(value: unknown, kind: FieldKind, opts?: { allowZero?: boolean }): number | null {
  const parsed = parseFiniteNumber(value);
  if (parsed === null) return null;
  const bound = FIELD_BOUNDS[kind];
  const allowZero = opts?.allowZero ?? bound.allowZero;
  if (parsed === 0 && !allowZero) return null;
  if (bound.exclusiveMin ? parsed <= bound.min : parsed < bound.min) return null;
  if (parsed >= bound.max) return null;
  return parsed;
}

export function fieldIsValid(value: unknown, kind: FieldKind): boolean {
  return parseField(value, kind) !== null;
}
