import type { Metric, Provenance, SourceKey, Unit } from "./types";

export function metric(
  value: number | null,
  unit: Unit,
  provenance: Provenance,
  source: SourceKey,
  asOf: string | null,
  extra?: { method?: string; reason?: string },
): Metric {
  if (value === null || !Number.isFinite(value)) {
    return {
      value: null,
      unit,
      provenance: "unavailable",
      source,
      as_of_utc: asOf,
      reason: extra?.reason ?? "No usable value from source",
      method: extra?.method,
    };
  }
  return {
    value,
    unit,
    provenance,
    source,
    as_of_utc: asOf,
    method: extra?.method,
  };
}

export function unavailable(
  unit: Unit,
  source: SourceKey,
  reason: string,
  asOf: string | null = null,
): Metric {
  return metric(null, unit, "unavailable", source, asOf, { reason });
}

export function worstProvenance(items: Array<Provenance | undefined>): Provenance {
  const rank: Record<Provenance, number> = {
    live: 0,
    estimated: 1,
    stale: 2,
    unavailable: 3,
  };
  let worst: Provenance = "live";
  for (const item of items) {
    if (!item) continue;
    if (rank[item] > rank[worst]) worst = item;
  }
  return worst;
}

export function derivedMetric(
  value: number | null,
  unit: Unit,
  inputs: Metric[],
  asOf: string | null,
  method: string,
): Metric {
  if (value === null || inputs.some((m) => m.value === null)) {
    return unavailable(unit, "derived", `Cannot derive: ${method}`, asOf);
  }
  const provenance = worstProvenance(inputs.map((m) => m.provenance));
  return metric(
    value,
    unit,
    provenance === "live" ? "estimated" : provenance,
    "derived",
    asOf,
    { method },
  );
}

export function pctDelta(latest: number | null, previous: number | null): number | null {
  if (latest === null || previous === null || previous === 0) return null;
  return ((latest - previous) / previous) * 100;
}

/** Display contract: null never becomes 0. Confirmed zeros stay 0. */
export function displayMetricValue(
  value: number | null,
  format: (n: number) => string,
): { text: string; unavailable: boolean } {
  if (value === null || !Number.isFinite(value)) {
    return { text: "—", unavailable: true };
  }
  return { text: format(value), unavailable: false };
}
