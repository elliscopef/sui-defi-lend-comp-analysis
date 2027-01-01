import type { FetchBundle } from "./fetch-bundle";
import { parseFiniteNumber, parseNonNegativeNumber } from "./finite";
import type { FetchResult } from "./http";
import { PROTOCOL_FETCH_SLUGS } from "./endpoints";
import { normalizeCoinType } from "./user-index/symbols";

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

/**
 * 7d chain-TVL math looks up a point near latest−7d. The series must span at
 * least 7 days so that lookup is inside the observed window.
 */
export const HISTORICAL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS = 7;

/**
 * 30d chain-TVL math needs 30 days of history. The scorer's ±3 day match window
 * would otherwise accept a 27-day series, whose oldest point sits 3 days from
 * the 30d target. Completeness requires the full 30-day span.
 */
export const HISTORICAL_CHAIN_TVL_30D_MIN_COVERAGE_DAYS = 30;

/** Stablecoin 30d Δ uses the same 30-day span as chain TVL. */
export const STABLECOIN_30D_MIN_COVERAGE_DAYS = 30;

/** Protocol 7d TVL / borrow deltas need a 7-day chainTvls span. */
export const PROTOCOL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS = 7;

const REQUIRED_PROTOCOL_SLUGS = ["navi-lending", "suilend", "fluid-lending", "current-lending"] as const;
const REQUIRED_ONCHAIN_PROTOCOLS = ["suilend", "current", "fluid"] as const;
const REQUIRED_YIELD_PROJECTS = ["suilend", "fluid-lending", "current"] as const;
const LENDING_PROTOCOL_SLUGS = new Set(["navi-lending", "suilend", "fluid-lending", "current-lending"]);
const SUI_COIN_TYPE = "0x2::sui::sui";

function resultFor(bundle: FetchBundle, key: string): FetchResult<unknown> | undefined {
  if (key.startsWith("protocol:")) {
    return bundle.protocols[key.slice("protocol:".length)] as FetchResult<unknown> | undefined;
  }
  return bundle[key as keyof FetchBundle] as FetchResult<unknown> | undefined;
}

function historyValue(row: unknown): { date: number; value: number } | null {
  if (!row || typeof row !== "object") return null;
  const record = row as {
    date?: unknown;
    tvl?: unknown;
    totalLiquidityUSD?: unknown;
    totalCirculatingUSD?: { peggedUSD?: unknown };
  };
  const date = parseFiniteNumber(record.date);
  const value =
    parseFiniteNumber(record.tvl) ??
    parseFiniteNumber(record.totalLiquidityUSD) ??
    parseFiniteNumber(record.totalCirculatingUSD?.peggedUSD);
  if (date === null || value === null || value < 0) return null;
  return { date, value };
}

function historyCovers(rows: unknown, days: number): boolean {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  const points = rows.map(historyValue);
  // Dropping an invalid history row can change the 7d/30d input, so any invalid row rejects the source.
  if (points.some((row) => row === null)) return false;
  const series = points as Array<{ date: number; value: number }>;
  const latest = series[series.length - 1];
  const earliest = series.reduce((min, point) => (point.date < min ? point.date : min), series[0].date);
  if (latest.date - earliest < days * 86400) return false;
  const target = latest.date - days * 86400;
  return series.some((point) => Math.abs(point.date - target) <= 3 * 86400);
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
    const values = matches.map((row) => parseNonNegativeNumber(row.total30d));
    if (values.some((value) => value === null)) return false;
    const unique = new Set(values);
    // Identical duplicates may be ignored; conflicting totals for one slug are incomplete.
    if (unique.size !== 1) return false;
  }
  return true;
}

function isSuiPriceKey(key: string): boolean {
  const lowered = key.trim().toLowerCase();
  if (lowered === "sui" || lowered === "coingecko:sui" || lowered === "sui:sui") return true;
  const normalized = (normalizeCoinType(key) ?? key).toLowerCase();
  return normalized === SUI_COIN_TYPE;
}

function coinPricesComplete(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const entries = Object.entries(data as Record<string, unknown>);
  if (entries.length === 0) return false;
  let suiPrice: number | null = null;
  for (const [key, raw] of entries) {
    const price = parseFiniteNumber(raw);
    if (price === null || price <= 0) return false;
    if (isSuiPriceKey(key)) suiPrice = price;
  }
  return suiPrice !== null;
}

function wormholeComplete(data: unknown): boolean {
  const txs = data && typeof data === "object" ? (data as { txs?: unknown }).txs : null;
  if (!Array.isArray(txs) || txs.length === 0) return false;
  let sawDestinations = false;
  for (const tx of txs) {
    if (!tx || typeof tx !== "object") return false;
    const row = tx as { volume?: unknown; destinations?: unknown };
    if (row.volume !== undefined && row.volume !== null && parseNonNegativeNumber(row.volume) === null) return false;
    if (!Array.isArray(row.destinations) || row.destinations.length === 0) return false;
    sawDestinations = true;
    for (const dest of row.destinations) {
      if (!dest || typeof dest !== "object") return false;
      const volume = (dest as { volume?: unknown }).volume;
      if (volume !== undefined && volume !== null && parseNonNegativeNumber(volume) === null) return false;
    }
  }
  return sawDestinations;
}

function graphqlSize(value: unknown): number | null {
  // GraphQL table sizes arrive as numeric strings. null and "" are invalid, not 0.
  return parseNonNegativeNumber(value);
}

function protocolSeriesComplete(data: unknown, slug: string): boolean {
  if (!data || typeof data !== "object") return false;
  const record = data as {
    currentChainTvls?: { Sui?: unknown };
    chainTvls?: Record<string, { tvl?: unknown } | undefined>;
  };
  if (parseNonNegativeNumber(record.currentChainTvls?.Sui) === null) return false;
  if (!historyCovers(record.chainTvls?.Sui?.tvl, PROTOCOL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS)) return false;
  if (LENDING_PROTOCOL_SLUGS.has(slug)) {
    if (parseNonNegativeNumber((record.currentChainTvls as { "Sui-borrowed"?: unknown } | undefined)?.["Sui-borrowed"]) === null) {
      return false;
    }
    if (!historyCovers(record.chainTvls?.["Sui-borrowed"]?.tvl, PROTOCOL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS)) return false;
  }
  return true;
}

/**
 * Shape-valid HTTP 200 can still be incomplete. Missing required rows, nested
 * objects, history coverage, or invalid values mark the source unavailable
 * rather than live.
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
    return (
      !Array.isArray(data) ||
      !data.some(
        (row) =>
          row &&
          typeof row === "object" &&
          (row as { name?: unknown }).name === "Sui" &&
          parseNonNegativeNumber((row as { tvl?: unknown }).tvl) !== null,
      )
    );
  }
  if (key === "historicalChainTvl") {
    return (
      !historyCovers(data, HISTORICAL_CHAIN_TVL_30D_MIN_COVERAGE_DAYS) ||
      !historyCovers(data, HISTORICAL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS)
    );
  }
  if (key === "stablecoins") return !historyCovers(data, STABLECOIN_30D_MIN_COVERAGE_DAYS);
  if (key === "fees" || key === "revenue") return !overviewHasRequiredRows(data);
  if (key === "yields") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows) || rows.length === 0) return true;
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row !== "object") return true;
      const item = row as { chain?: unknown; project?: unknown; tvlUsd?: unknown };
      if (item.chain !== "Sui") continue;
      if (!(REQUIRED_YIELD_PROJECTS as readonly string[]).includes(String(item.project))) continue;
      if (parseNonNegativeNumber(item.tvlUsd) === null) return true;
      seen.add(String(item.project));
    }
    return REQUIRED_YIELD_PROJECTS.some((project) => !seen.has(project));
  }
  if (key === "naviPools") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows) || rows.length === 0) return true;
    return rows.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { totalSupplyAmount?: unknown; borrowedAmount?: unknown; oracle?: { price?: unknown } };
      return (
        parseNonNegativeNumber(item.totalSupplyAmount) === null ||
        parseNonNegativeNumber(item.borrowedAmount) === null ||
        parseFiniteNumber(item.oracle?.price) === null ||
        (parseFiniteNumber(item.oracle?.price) ?? 0) <= 0
      );
    });
  }
  if (key === "bridgeAggregators") {
    if (!data || typeof data !== "object") return true;
    const record = data as { total7d?: unknown; total30d?: unknown };
    return parseNonNegativeNumber(record.total7d) === null || parseNonNegativeNumber(record.total30d) === null;
  }
  if (key === "suiPrice" || key === "suiPct1d" || key === "suiPct7d") {
    const coins = data && typeof data === "object" ? (data as { coins?: Record<string, unknown> }).coins : null;
    const sui = coins?.["coingecko:sui"];
    if (key === "suiPrice") {
      return !sui || typeof sui !== "object" || parseFiniteNumber((sui as { price?: unknown }).price) === null || (parseFiniteNumber((sui as { price?: unknown }).price) ?? 0) <= 0;
    }
    return parseFiniteNumber(sui) === null;
  }
  if (key === "wormhole7d" || key === "wormhole30d") return !wormholeComplete(data);
  if (key === "onchainPools") {
    const pools = data && typeof data === "object" ? (data as { pools?: unknown }).pools : null;
    if (!Array.isArray(pools) || pools.length === 0) return true;
    const seen = new Set<string>();
    for (const pool of pools) {
      if (!pool || typeof pool !== "object") return true;
      const row = pool as { protocol_id?: unknown; supplied_native?: unknown; borrowed_native?: unknown };
      if (typeof row.protocol_id === "string") seen.add(row.protocol_id);
      if (row.supplied_native != null && parseNonNegativeNumber(row.supplied_native) === null) return true;
      if (row.borrowed_native != null && parseNonNegativeNumber(row.borrowed_native) === null) return true;
    }
    return REQUIRED_ONCHAIN_PROTOCOLS.some((protocol) => !seen.has(protocol));
  }
  if (key === "coinPrices") return !coinPricesComplete(data);
  if (key === "naviStats") {
    const inner = data && typeof data === "object" ? (data as { data?: { tvl?: unknown; userAmount?: unknown } }).data : null;
    return !inner || parseNonNegativeNumber(inner.tvl) === null || parseNonNegativeNumber(inner.userAmount) === null;
  }
  if (key === "graphqlUsers") {
    const inner = data && typeof data === "object" ? (data as { data?: Record<string, unknown> }).data : null;
    const navi = inner?.naviStorage as { asMoveObject?: { contents?: { json?: { user_info?: { size?: unknown } } } } } | undefined;
    const suilend = inner?.suilendMarket as { asMoveObject?: { contents?: { json?: { obligations?: { size?: unknown } } } } } | undefined;
    return graphqlSize(navi?.asMoveObject?.contents?.json?.user_info?.size) === null || graphqlSize(suilend?.asMoveObject?.contents?.json?.obligations?.size) === null;
  }
  if (key === "graphqlPools") {
    const nodes = (data as { data?: { address?: { dynamicFields?: { nodes?: unknown } } } })?.data?.address?.dynamicFields?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0) return true;
    return nodes.some((node) => {
      if (!node || typeof node !== "object") return true;
      const json = (node as { value?: { json?: { id?: unknown; supply_balance?: { user_state?: { size?: unknown } }; borrow_balance?: { user_state?: { size?: unknown } } } } }).value?.json;
      if (!json || json.id === undefined) return true;
      return graphqlSize(json.supply_balance?.user_state?.size) === null || graphqlSize(json.borrow_balance?.user_state?.size) === null;
    });
  }
  if (key === "voloVaults") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows) || rows.length === 0) return true;
    return rows.some((row) => !row || typeof row !== "object" || parseNonNegativeNumber((row as { totalStakedUsd?: unknown }).totalStakedUsd) === null);
  }
  if (key === "dexs") {
    const record = data && typeof data === "object" ? (data as { total24h?: unknown }) : null;
    return !record || parseNonNegativeNumber(record.total24h) === null;
  }
  if (key === "merklOpportunities" || key === "merklCampaigns") {
    return !Array.isArray(data) || data.length === 0;
  }
  if (key.startsWith("protocol:")) return !protocolSeriesComplete(data, key.slice("protocol:".length));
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
