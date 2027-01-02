export type DedupeResult<T> = { ok: true; rows: T[] } | { ok: false; reason: string };

/**
 * Deduplicate a keyed collection. Identical duplicates collapse to one row.
 * Conflicting duplicates make the collection invalid.
 */
export function dedupeKeyed<T>(
  rows: T[],
  keyOf: (row: T) => string | null,
  fingerprintOf: (row: T) => string,
): DedupeResult<T> {
  const seen = new Map<string, string>();
  const out: T[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    if (key === null || key === "") return { ok: false, reason: "missing key" };
    const fingerprint = fingerprintOf(row);
    const previous = seen.get(key);
    if (previous === undefined) {
      seen.set(key, fingerprint);
      out.push(row);
      continue;
    }
    if (previous !== fingerprint) return { ok: false, reason: `conflicting duplicate ${key}` };
  }
  return { ok: true, rows: out };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) out[key] = canonical(record[key]);
  return out;
}

/** Key order does not change the fingerprint. */
export function stableFingerprint(value: unknown): string {
  return JSON.stringify(canonical(value));
}
