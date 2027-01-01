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

const REQUIRED_PROTOCOL_SLUGS = ["navi-lending", "suilend", "fluid-lending", "current-lending"] as const;

function historyCovers(rows: unknown, days: number): boolean {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  const points = rows
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const record = row as { date?: unknown; tvl?: unknown; totalCirculatingUSD?: { peggedUSD?: unknown } };
      const date = Number(record.date);
      const value = typeof record.tvl === "number" ? record.tvl : record.totalCirculatingUSD?.peggedUSD;
      if (!Number.isFinite(date) || typeof value !== "number" || !Number.isFinite(value)) return null;
      return { date, value };
    })
    .filter((row): row is { date: number; value: number } => row !== null);
  // Dropping an invalid history row can change the 7d/30d input, so any invalid row rejects the source.
  if (points.length !== rows.length) return false;
  const latest = points[points.length - 1];
  const target = latest.date - days * 86400;
  return points.some((point) => Math.abs(point.date - target) <= 3 * 86400);
}

function overviewHasRequiredRows(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const protocols = (data as { protocols?: unknown }).protocols;
  if (!Array.isArray(protocols) || protocols.length === 0) return false;
  for (const slug of REQUIRED_PROTOCOL_SLUGS) {
    const matches = protocols.filter(
      (item) => item && typeof item === "object" && (item as { slug?: unknown }).slug === slug,
    ) as Array<{ total30d?: unknown }>;
    if (matches.length === 0) return false;
    if (matches.some((row) => typeof row.total30d !== "number" || !Number.isFinite(row.total30d))) return false;
  }
  return true;
}

/**
 * Shape-valid HTTP 200 can still be incomplete. Missing required rows, nested
 * objects, or history coverage marks the source unavailable rather than live.
 *
 * The competitor user index is excluded from this registry. Decision inputs do
 * not read competitor user counts; those counts are a display badge, and a page
 * load does not wait for the background enumeration.
 */
export function sourceIsIncomplete(key: string, result: FetchResult<unknown>): boolean {
  if (!result.ok) return false;
  const data = result.data;
  if (data == null) return true;
  if (key === "chains") {
    return !Array.isArray(data) || !data.some((row) => row && typeof row === "object" && (row as { name?: unknown }).name === "Sui" && typeof (row as { tvl?: unknown }).tvl === "number");
  }
  if (key === "historicalChainTvl") return !historyCovers(data, 30) || !historyCovers(data, 7);
  if (key === "stablecoins") return !historyCovers(data, 30);
  if (key === "fees" || key === "revenue") return !overviewHasRequiredRows(data);
  if (key === "yields" || key === "naviPools") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    return !Array.isArray(rows) || rows.length === 0;
  }
  if (key === "bridgeAggregators") {
    if (!data || typeof data !== "object") return true;
    const record = data as { total7d?: unknown; total30d?: unknown };
    return typeof record.total7d !== "number" || typeof record.total30d !== "number";
  }
  if (key === "suiPrice" || key === "suiPct1d" || key === "suiPct7d") {
    const coins = data && typeof data === "object" ? (data as { coins?: Record<string, unknown> }).coins : null;
    const sui = coins?.["coingecko:sui"];
    if (key === "suiPrice") return !sui || typeof sui !== "object" || typeof (sui as { price?: unknown }).price !== "number";
    return typeof sui !== "number";
  }
  if (key === "wormhole7d" || key === "wormhole30d") {
    const txs = data && typeof data === "object" ? (data as { txs?: unknown }).txs : null;
    return !Array.isArray(txs) || txs.length === 0;
  }
  if (key === "onchainPools") {
    const pools = data && typeof data === "object" ? (data as { pools?: unknown }).pools : null;
    return !Array.isArray(pools) || pools.length === 0;
  }
  if (key === "coinPrices") return !data || typeof data !== "object" || Object.keys(data as object).length === 0;
  if (key === "naviStats") {
    const inner = data && typeof data === "object" ? (data as { data?: { tvl?: unknown; userAmount?: unknown } }).data : null;
    return !inner || typeof inner.tvl !== "number" || typeof inner.userAmount !== "number";
  }
  if (key === "graphqlUsers") {
    const inner = data && typeof data === "object" ? (data as { data?: Record<string, unknown> }).data : null;
    const navi = inner?.naviStorage as { asMoveObject?: { contents?: { json?: { user_info?: { size?: unknown } } } } } | undefined;
    const suilend = inner?.suilendMarket as { asMoveObject?: { contents?: { json?: { obligations?: { size?: unknown } } } } } | undefined;
    const naviSize = Number(navi?.asMoveObject?.contents?.json?.user_info?.size);
    const suilendSize = Number(suilend?.asMoveObject?.contents?.json?.obligations?.size);
    return !Number.isFinite(naviSize) || !Number.isFinite(suilendSize);
  }
  if (key === "graphqlPools") {
    const nodes = (data as { data?: { address?: { dynamicFields?: { nodes?: unknown } } } })?.data?.address?.dynamicFields?.nodes;
    return !Array.isArray(nodes) || nodes.length === 0;
  }
  if (key === "voloVaults") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    return !Array.isArray(rows) || rows.length === 0;
  }
  if (key === "dexs") {
    const record = data && typeof data === "object" ? (data as { total24h?: unknown }) : null;
    return !record || typeof record.total24h !== "number";
  }
  if (key === "merklOpportunities" || key === "merklCampaigns") {
    return !Array.isArray(data) || data.length === 0;
  }
  if (key.startsWith("protocol:")) {
    const current = data && typeof data === "object" ? (data as { currentChainTvls?: { Sui?: unknown } }).currentChainTvls : null;
    return !current || typeof current.Sui !== "number";
  }
  return false;
}

/** @deprecated Use sourceIsIncomplete. Kept as the completeness entry point for older call sites. */
export function sourceIsEmpty(key: string, result: FetchResult<unknown>): boolean {
  return sourceIsIncomplete(key, result);
}

export function registryStatus(
  bundle: FetchBundle,
  staleKeys: string[] = [],
): { healthy: boolean; failed: string[] } {
  const stale = new Set(staleKeys);
  const failed: string[] = [];
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = resultFor(bundle, key);
    if (!result || !result.ok || sourceIsIncomplete(key, result) || stale.has(key)) failed.push(key);
  }
  return { healthy: failed.length === 0, failed };
}

/** Turn empty successful payloads into failures before they are scored or saved. */
export function rejectEmptySources(bundle: FetchBundle): FetchBundle {
  const next: FetchBundle = { ...bundle, protocols: { ...bundle.protocols } };
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = resultFor(next, key);
    if (!result || !result.ok || !sourceIsIncomplete(key, result)) continue;
    const failed = {
      ok: false as const,
      error: `${key} returned incomplete data`,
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
