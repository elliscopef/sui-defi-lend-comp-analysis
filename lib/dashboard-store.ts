import { applyLastGood, applyUserIndex, buildDashboardPayload, markStale } from "./build-payload";
import { fetchAllSources, type FetchBundle } from "./fetch-bundle";
import type { FetchResult } from "./http";
import {
  persistSuccessfulSources,
  restoreFailedSources,
} from "./last-good-store";
import { ensureUserIndexStarted } from "./user-index/store";
import type { DashboardPayload, PoolRow, ProtocolRow } from "./types";

const TTL_MS = 300_000;
const COOLDOWN_MS = 10_000;

let cache: { payload: DashboardPayload; storedAt: number } | null = null;
let inflight: Promise<DashboardPayload> | null = null;
let lastManualAt = 0;

const SOURCE_KEYS = [
  "chains",
  "historicalChainTvl",
  "stablecoins",
  "dexs",
  "suiPrice",
  "suiPct1d",
  "suiPct7d",
  "wormhole7d",
  "wormhole30d",
  "bridgeAggregators",
  "fees",
  "revenue",
  "yields",
  "merklOpportunities",
  "merklCampaigns",
  "naviPools",
  "naviStats",
  "graphqlUsers",
  "graphqlPools",
  "onchainPools",
  "coinPrices",
  "voloVaults",
] as const;

export function getCachedPayload(): DashboardPayload | null {
  return cache?.payload ?? null;
}

export function cacheAgeMs(): number {
  return cache ? Date.now() - cache.storedAt : Number.POSITIVE_INFINITY;
}

export function resetDashboardMemory(): void {
  cache = null;
  inflight = null;
  lastManualAt = 0;
}

function sourceEntries(bundle: FetchBundle): Array<[string, FetchResult<unknown>]> {
  const entries: Array<[string, FetchResult<unknown>]> = SOURCE_KEYS.map((key) => [
    key,
    bundle[key] as FetchResult<unknown>,
  ]);
  for (const [slug, result] of Object.entries(bundle.protocols)) {
    entries.push([`protocol:${slug}`, result as FetchResult<unknown>]);
  }
  return entries;
}

async function restoreBundle(bundle: FetchBundle): Promise<{ bundle: FetchBundle; staleKeys: string[] }> {
  const flat: Record<string, unknown> = {};
  for (const [key, result] of sourceEntries(bundle)) flat[key] = result;
  const restored = await restoreFailedSources(flat, Object.keys(flat));
  const next: FetchBundle = { ...bundle, protocols: { ...bundle.protocols } };
  for (const key of SOURCE_KEYS) {
    (next as unknown as Record<string, unknown>)[key] = restored.bundle[key];
  }
  for (const slug of Object.keys(bundle.protocols)) {
    const restoredProtocol = restored.bundle[`protocol:${slug}`] as FetchResult<unknown> | undefined;
    if (restoredProtocol) next.protocols[slug] = restoredProtocol as FetchBundle["protocols"][string];
  }
  return { bundle: next, staleKeys: restored.staleKeys };
}

function markRestoredStale(payload: DashboardPayload, staleKeys: string[]): DashboardPayload {
  if (!staleKeys.length) return payload;
  const stale = new Set(staleKeys);
  if (payload.sections.pools.data) {
    payload.sections.pools.data = payload.sections.pools.data.map((row: PoolRow) => {
      const naviStale = row.protocol_id === "navi" && stale.has("naviPools");
      const competitorStale = row.protocol_id !== "navi" && (stale.has("yields") || stale.has("onchainPools"));
      return naviStale || competitorStale ? markStale(row) : row;
    });
    if ([...stale].some((k) => k === "naviPools" || k === "yields" || k === "onchainPools")) {
      payload.sections.pools.status = "degraded";
      payload.sections.pools.warnings = [
        ...(payload.sections.pools.warnings ?? []),
        "Stale: pool rows restored from persisted last-good source data",
      ];
    }
  }
  if (payload.sections.protocols.data) {
    const slugById: Record<string, string> = {
      navi: "navi-lending",
      suilend: "suilend",
      fluid: "fluid-lending",
      current: "current-lending",
    };
    let changed = false;
    payload.sections.protocols.data = payload.sections.protocols.data.map((row: ProtocolRow) => {
      if (stale.has(`protocol:${slugById[row.id]}`)) {
        changed = true;
        return markStale(row);
      }
      return row;
    });
    if (changed) {
      payload.sections.protocols.status = "degraded";
      payload.sections.protocols.warnings = [
        ...(payload.sections.protocols.warnings ?? []),
        "Stale: protocol rows restored from persisted last-good source data",
      ];
    }
  }
  if (
    payload.sections.macro.data &&
    ["chains", "historicalChainTvl", "stablecoins", "suiPrice", "dexs"].some((k) => stale.has(k))
  ) {
    payload.sections.macro.data = markStale(payload.sections.macro.data);
    payload.sections.macro.status = "degraded";
  }
  if (payload.sections.subsidies.data && (stale.has("merklCampaigns") || stale.has("merklOpportunities"))) {
    payload.sections.subsidies.data = markStale(payload.sections.subsidies.data);
    payload.sections.subsidies.status = "degraded";
  }
  const sourceHit: Record<string, string[]> = {
    navi_mcp: ["naviPools", "naviStats", "voloVaults"],
    defillama: ["chains", "historicalChainTvl", "stablecoins", "yields", "fees", "revenue", "protocol:navi-lending", "protocol:suilend", "protocol:fluid-lending", "protocol:current-lending"],
    merkl: ["merklCampaigns", "merklOpportunities"],
    sui_rpc: ["graphqlUsers", "graphqlPools"],
    wormhole: ["wormhole7d", "wormhole30d"],
    sui_reserves: ["onchainPools", "coinPrices"],
  };
  payload.meta.sources = payload.meta.sources.map((s) =>
    (sourceHit[s.key] ?? []).some((k) => stale.has(k)) ? { ...s, status: "stale" } : s,
  );
  payload.meta.served_from_last_good = true;
  payload.overallStatus = payload.overallStatus === "ok" ? "partial" : payload.overallStatus;
  return payload;
}

function finalizeStatus(payload: DashboardPayload, previous: DashboardPayload | null): DashboardPayload {
  const degraded = Object.values(payload.sections).some((section) => section.status !== "ok");
  const used = Object.values(payload.sections).some((section) =>
    (section.warnings ?? []).some((w) => w.startsWith("Stale:")),
  );
  payload.meta.served_from_last_good = Boolean(payload.meta.served_from_last_good || used);
  payload.meta.last_good_utc = payload.meta.served_from_last_good
    ? previous?.valuationTimestampUtc ?? payload.valuationTimestampUtc
    : payload.valuationTimestampUtc;
  if (degraded || payload.meta.served_from_last_good) {
    if (payload.overallStatus === "ok") payload.overallStatus = "partial";
    payload.meta.refresh = {
      ...payload.meta.refresh,
      status: payload.overallStatus === "error" ? "failed" : "partial_failure",
    };
  }
  if (used) {
    payload.meta.sources = payload.meta.sources.map((s) =>
      s.status === "unavailable"
        ? { ...s, status: "stale", last_success_utc: previous?.valuationTimestampUtc ?? s.last_success_utc }
        : s,
    );
  }
  return payload;
}

async function pull(trigger: "manual" | "auto" | "initial"): Promise<DashboardPayload> {
  try {
    const fetched = await fetchAllSources();
    const fetchedAt = new Date().toISOString();
    await persistSuccessfulSources(sourceEntries(fetched), fetchedAt);
    const restored = await restoreBundle(fetched);
    const fresh = markRestoredStale(buildDashboardPayload(restored.bundle, trigger), restored.staleKeys);
    const merged = finalizeStatus(
      applyUserIndex(applyLastGood(fresh, cache?.payload ?? null)),
      cache?.payload ?? null,
    );
    cache = { payload: merged, storedAt: Date.now() };
    return merged;
  } catch (err) {
    if (cache?.payload) {
      return applyUserIndex({
        ...markStale(cache.payload),
        overallStatus: "partial",
        meta: {
          ...cache.payload.meta,
          served_from_last_good: true,
          last_good_utc: cache.payload.valuationTimestampUtc,
          refresh: { ...cache.payload.meta.refresh, status: "partial_failure", trigger },
        },
      });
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
