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

function writeCanonical(value: unknown, parts: string[]): void {
  if (value === null || typeof value !== "object") {
    parts.push(JSON.stringify(value) ?? "null");
    return;
  }
  if (Array.isArray(value)) {
    parts.push("[");
    for (let i = 0; i < value.length; i++) {
      if (i) parts.push(",");
      writeCanonical(value[i], parts);
    }
    parts.push("]");
    return;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  parts.push("{");
  for (let i = 0; i < keys.length; i++) {
    if (i) parts.push(",");
    parts.push(JSON.stringify(keys[i]), ":");
    writeCanonical(record[keys[i]], parts);
  }
  parts.push("}");
}

const fingerprintCache = new WeakMap<object, string>();

/** Key order does not change the fingerprint. */
export function stableFingerprint(value: unknown): string {
  if (value && typeof value === "object") {
    const cached = fingerprintCache.get(value);
    if (cached !== undefined) return cached;
    const parts: string[] = [];
    writeCanonical(value, parts);
    const fingerprint = parts.join("");
    fingerprintCache.set(value, fingerprint);
    return fingerprint;
  }
  return JSON.stringify(value ?? null);
}
