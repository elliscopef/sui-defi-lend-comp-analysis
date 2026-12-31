import { applyLastGood, applyUserIndex, buildDashboardPayload } from "./build-payload";
import { fetchAllSources } from "./fetch-bundle";
import { ensureUserIndexStarted } from "./user-index/store";
import type { DashboardPayload } from "./types";

const TTL_MS = 300_000;
const COOLDOWN_MS = 10_000;

let cache: { payload: DashboardPayload; storedAt: number } | null = null;
let inflight: Promise<DashboardPayload> | null = null;
let lastManualAt = 0;

export function getCachedPayload(): DashboardPayload | null {
  return cache?.payload ?? null;
}

export function cacheAgeMs(): number {
  return cache ? Date.now() - cache.storedAt : Number.POSITIVE_INFINITY;
}

function markLastGood(payload: DashboardPayload, previous: DashboardPayload | null): DashboardPayload {
  const used = Object.values(payload.sections).some((section) =>
    (section.warnings ?? []).some((w) => w.startsWith("Stale:")),
  );
  payload.meta.served_from_last_good = used;
  payload.meta.last_good_utc = used ? previous?.valuationTimestampUtc ?? payload.valuationTimestampUtc : payload.valuationTimestampUtc;
  if (used) {
    payload.meta.sources = payload.meta.sources.map((s) =>
      s.status === "unavailable" ? { ...s, status: "stale", last_success_utc: previous?.valuationTimestampUtc ?? s.last_success_utc } : s,
    );
  }
  return payload;
}

async function pull(trigger: "manual" | "auto" | "initial"): Promise<DashboardPayload> {
  try {
    const bundle = await fetchAllSources();
    const fresh = buildDashboardPayload(bundle, trigger);
    const merged = markLastGood(applyUserIndex(applyLastGood(fresh, cache?.payload ?? null)), cache?.payload ?? null);
    cache = { payload: merged, storedAt: Date.now() };
    return merged;
  } catch (err) {
    if (cache?.payload) {
      const stale = applyUserIndex({
        ...cache.payload,
        overallStatus: "partial",
        meta: {
          ...cache.payload.meta,
          served_from_last_good: true,
          last_good_utc: cache.payload.valuationTimestampUtc,
          refresh: { ...cache.payload.meta.refresh, status: "partial_failure", trigger },
        },
      });
      return stale;
    }
    throw err;
  }
}

export async function getDashboard(opts: {
  refresh?: boolean;
  trigger?: "manual" | "auto" | "initial";
}): Promise<{ payload: DashboardPayload; cooldown: boolean; cooldownRemainingMs: number }> {
  ensureUserIndexStarted();
  const refresh = Boolean(opts.refresh);
  const trigger = opts.trigger ?? (refresh ? "manual" : cache ? "auto" : "initial");

  if (refresh) {
    const elapsed = Date.now() - lastManualAt;
    if (lastManualAt && elapsed < COOLDOWN_MS && cache && !inflight) {
      return {
        payload: applyUserIndex({
          ...cache.payload,
          meta: {
            ...cache.payload.meta,
            refresh: {
              ...cache.payload.meta.refresh,
              cooldown_remaining_ms: COOLDOWN_MS - elapsed,
            },
          },
        }),
        cooldown: true,
        cooldownRemainingMs: COOLDOWN_MS - elapsed,
      };
    }
  } else if (cache && Date.now() - cache.storedAt < TTL_MS) {
    const age = Math.round((Date.now() - cache.storedAt) / 1000);
    const payload = applyUserIndex({
      ...cache.payload,
      meta: {
        ...cache.payload.meta,
        sources: cache.payload.meta.sources.map((s) => ({ ...s, cache_age_s: age })),
      },
    });
    return { payload, cooldown: false, cooldownRemainingMs: 0 };
  }

  if (inflight) {
    const payload = applyUserIndex(await inflight);
    return { payload, cooldown: false, cooldownRemainingMs: 0 };
  }

  inflight = pull(trigger).finally(() => {
    inflight = null;
  });
  if (refresh) lastManualAt = Date.now();
  const payload = applyUserIndex(await inflight);
  return { payload, cooldown: false, cooldownRemainingMs: 0 };
}
