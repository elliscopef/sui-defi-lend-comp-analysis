import type { FetchBundle } from "./fetch-bundle";
import type { FetchResult } from "./http";
import { PROTOCOL_FETCH_SLUGS } from "./endpoints";

/**
 * Every source that feeds the decision score or its confidence, directly or
 * through a derived input. A baseline is saved only when every entry is live
 * and non-empty. p4b stays on the allow-missing list in dashboard-store.
 */
export const DECISION_SOURCE_REGISTRY = [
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
  ...PROTOCOL_FETCH_SLUGS.map((slug) => `protocol:${slug}`),
] as const;

export type DecisionSourceKey = (typeof DECISION_SOURCE_REGISTRY)[number];

function resultFor(bundle: FetchBundle, key: string): FetchResult<unknown> | undefined {
  if (key.startsWith("protocol:")) {
    return bundle.protocols[key.slice("protocol:".length)] as FetchResult<unknown> | undefined;
  }
  return bundle[key as keyof FetchBundle] as FetchResult<unknown> | undefined;
}

/** Shape-valid HTTP 200 with no usable rows is missing data, not a live source. */
export function sourceIsEmpty(key: string, result: FetchResult<unknown>): boolean {
  if (!result.ok) return false;
  const data = result.data;
  if (data == null) return true;
  if (Array.isArray(data)) return data.length === 0;
  if (typeof data !== "object") return true;
  const record = data as Record<string, unknown>;
  if (key === "fees" || key === "revenue") {
    return !Array.isArray(record.protocols) || record.protocols.length === 0;
  }
  if (key === "yields" || key === "naviPools") {
    return !Array.isArray(record.data) || record.data.length === 0;
  }
  if (key === "bridgeAggregators") {
    return record.total7d == null && record.total30d == null && record.total24h == null;
  }
  if (key === "suiPrice" || key === "suiPct1d" || key === "suiPct7d") {
    const coins = record.coins;
    return !coins || typeof coins !== "object" || Object.keys(coins as object).length === 0;
  }
  if (key === "onchainPools") {
    return !Array.isArray(record.pools) || record.pools.length === 0;
  }
  if (key === "coinPrices") return Object.keys(record).length === 0;
  if (key === "naviStats") {
    const inner = record.data;
    return !inner || typeof inner !== "object";
  }
  if (key === "voloVaults") {
    return !Array.isArray(record.data) || record.data.length === 0;
  }
  if (key === "dexs") {
    return record.total24h == null && record.total7d == null;
  }
  if (key.startsWith("protocol:")) {
    const current = record.currentChainTvls;
    return !current || typeof current !== "object" || Object.keys(current as object).length === 0;
  }
  return false;
}

export function registryStatus(
  bundle: FetchBundle,
  staleKeys: string[] = [],
): { healthy: boolean; failed: string[] } {
  const stale = new Set(staleKeys);
  const failed: string[] = [];
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = resultFor(bundle, key);
    if (!result || !result.ok || sourceIsEmpty(key, result) || stale.has(key)) failed.push(key);
  }
  return { healthy: failed.length === 0, failed };
}

/** Turn empty successful payloads into failures before they are scored or saved. */
export function rejectEmptySources(bundle: FetchBundle): FetchBundle {
  const next: FetchBundle = { ...bundle, protocols: { ...bundle.protocols } };
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = resultFor(next, key);
    if (!result || !result.ok || !sourceIsEmpty(key, result)) continue;
    const failed = {
      ok: false as const,
      error: `${key} returned empty data`,
      latencyMs: result.latencyMs,
      status: result.status,
    };
    if (key.startsWith("protocol:")) {
      next.protocols[key.slice("protocol:".length)] = failed as FetchBundle["protocols"][string];
    } else {
      (next as unknown as Record<string, unknown>)[key] = failed;
    }
  }
  return next;
}
