import { dedupeKeyed, stableFingerprint } from "./dedupe";
import type { FetchBundle } from "./fetch-bundle";
import { parseApiNumber, parseField, type FieldKind } from "./finite";

const FIELD_BOUNDS_TOKEN_MAX = 1e15;

/** NAVI and GraphQL publish some numeric fields as strings. Other sources must use JSON numbers. */
function apiField(value: unknown, kind: FieldKind, opts?: { allowZero?: boolean }): number | null {
  const parsed = parseApiNumber(value);
  if (parsed === null) return null;
  return parseField(parsed, kind, opts);
}
import type { FetchResult } from "./http";
import { PROTOCOL_FETCH_SLUGS } from "./endpoints";
import { normalizeCoinType } from "./user-index/symbols";
import { secondaryFieldsInvalid } from "./field-specs";
import {
  allowNullOptionalFeeRevenue,
  applyRequiredIdOverrides,
  REQUIRED_GRAPHQL_POOL_IDS,
  REQUIRED_ONCHAIN_POOL_IDS,
  REQUIRED_VOLO_VAULT_IDS,
  REQUIRED_YIELD_POOL_IDS,
} from "./required-members";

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

export const HISTORICAL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS = 7;
export const HISTORICAL_CHAIN_TVL_30D_MIN_COVERAGE_DAYS = 30;
export const STABLECOIN_30D_MIN_COVERAGE_DAYS = 30;
export const PROTOCOL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS = 7;

export const SUI_COIN_TYPE = "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI";
export const USDC_COIN_TYPE = "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC";

const REQUIRED_PROTOCOL_SLUGS = ["navi-lending", "suilend", "fluid-lending", "current-lending"] as const;
const REQUIRED_ONCHAIN_PROTOCOLS = ["suilend", "current", "fluid"] as const;
const REQUIRED_YIELD_PROJECTS = ["suilend", "fluid-lending", "current"] as const;
const LENDING_PROTOCOL_SLUGS = new Set(["navi-lending", "suilend", "fluid-lending", "current-lending"]);
/** Static core NAVI pools. Membership never follows whatever the last healthy run happened to contain. */
export const CORE_NAVI_REQUIRED_SYMBOLS = ["USDC", "USDSUI", "SUI"] as const;
/** Every NAVI pool displayed on the 2027-01-01 capture. Only the core pools cannot be overridden. */
export const REQUIRED_NAVI_POOL_IDS = [
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
  "10", "11", "12", "13", "14", "15", "16", "17", "18", "19",
  "20", "21", "22", "23", "24", "25", "26", "27", "28", "29",
  "30", "31", "32", "33", "34",
] as const;
export const REQUIRED_NAVI_POOL_SYMBOLS = REQUIRED_NAVI_POOL_IDS;
export const USDSUI_COIN_TYPE = "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI";
export const REQUIRED_PRICE_COINS = [SUI_COIN_TYPE, USDC_COIN_TYPE, USDSUI_COIN_TYPE] as const;
/** Live token supplies captured for per-token bounds. A value at or above 1000x live fails. */
export const LIVE_TOKEN_SUPPLY: Record<string, number> = {
  NAVX: 245_848_826.86088705,
  DEEP: 243_021_392_731.4609,
  WAL: 100_729_458.66502139,
};
export const TOKEN_BOUND_MULTIPLE = 1000;
/**
 * Two aliases of the same coin may differ by at most this fraction.
 * 0.5% covers ordinary feed rounding and rejects a conflicting quote.
 */
export const PRICE_ALIAS_TOLERANCE = 0.005;
/**
 * Core NAVI pools are never auto-delisted. Removing USDC, USDSUI, or SUI from
 * the required set is an explicit owner change to CORE_NAVI_REQUIRED_SYMBOLS.
 */
export const CORE_POOL_DELISTING = "owner-only" as const;

export type SourceMembership = Record<string, string[]>;

export interface RequiredAbsenceState {
  schema: 2;
  missingSince: Record<string, string>;
}

export interface SourceValidationContext {
  bundle?: FetchBundle;
  previousMembers?: SourceMembership;
  delisted?: string[];
}

function resultFor(bundle: FetchBundle, key: string): FetchResult<unknown> | undefined {
  if (key.startsWith("protocol:")) {
    return bundle.protocols[key.slice("protocol:".length)] as FetchResult<unknown> | undefined;
  }
  return bundle[key as keyof FetchBundle] as FetchResult<unknown> | undefined;
}

function isSuiPriceKey(key: string): boolean {
  const lowered = key.trim().toLowerCase();
  if (lowered === "sui" || lowered === "coingecko:sui" || lowered === "sui:sui") return true;
  return (normalizeCoinType(key) ?? key) === SUI_COIN_TYPE;
}

function isUsdcPriceKey(key: string): boolean {
  return (normalizeCoinType(key) ?? key) === USDC_COIN_TYPE;
}

function historyValue(row: unknown, valueKind: "usd"): { date: number; value: number } | null {
  if (!row || typeof row !== "object") return null;
  const record = row as {
    date?: unknown;
    tvl?: unknown;
    totalLiquidityUSD?: unknown;
    totalCirculatingUSD?: { peggedUSD?: unknown };
  };
  const date = parseApiNumber(record.date);
  const value =
    parseField(record.tvl, valueKind) ??
    parseField(record.totalLiquidityUSD, valueKind) ??
    parseField(record.totalCirculatingUSD?.peggedUSD, valueKind);
  if (date === null || date <= 0 || value === null) return null;
  return { date, value };
}

function historyCovers(rows: unknown, days: number): boolean {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  const deduped = dedupeKeyed(
    rows,
    (row) => {
      const point = historyValue(row, "usd");
      return point ? String(point.date) : null;
    },
    (row) => stableFingerprint(historyValue(row, "usd")),
  );
  if (!deduped.ok) return false;
  const points = deduped.rows.map((row) => historyValue(row, "usd"));
  if (points.some((row) => row === null)) return false;
  const series = points as Array<{ date: number; value: number }>;
  const latest = series[series.length - 1];
  const earliest = series.reduce((min, point) => (point.date < min ? point.date : min), series[0].date);
  if (latest.date - earliest < days * 86400) return false;
  const target = latest.date - days * 86400;
  return series.some((point) => Math.abs(point.date - target) <= 3 * 86400);
}

function overviewRows(data: unknown): Array<{ slug?: unknown; total30d?: unknown; total7d?: unknown; total24h?: unknown }> | null {
  if (!data || typeof data !== "object") return null;
  const protocols = (data as { protocols?: unknown }).protocols;
  return Array.isArray(protocols) ? (protocols as Array<{ slug?: unknown; total30d?: unknown }>) : null;
}

function overviewHasRequiredRows(data: unknown): boolean {
  const protocols = overviewRows(data);
    if (!protocols || protocols.length === 0) return false;
    if (protocols.some((row) => !row || typeof row !== "object" || typeof row.slug !== "string" || !row.slug)) return false;
  const keyed = protocols.filter((row) => typeof row.slug === "string" && row.slug);
  const deduped = dedupeKeyed(
    keyed,
    (row) => String(row.slug),
    (row) => stableFingerprint(row),
  );
  if (!deduped.ok) return false;
  for (const row of deduped.rows) {
    if (row.total30d === undefined || row.total30d === null) {
      if (!allowNullOptionalFeeRevenue() && !(REQUIRED_PROTOCOL_SLUGS as readonly string[]).includes(String(row.slug ?? ""))) return false;
      continue;
    }
    if (parseField(row.total30d, "usd", { allowZero: true }) === null) return false;
  }
  for (const slug of REQUIRED_PROTOCOL_SLUGS) {
    const hit = deduped.rows.find((row) => row.slug === slug);
    if (!hit || parseField(hit.total30d, "usd") === null) return false;
  }
  return true;
}

function wormholeComplete(data: unknown): boolean {
  const txs = data && typeof data === "object" ? (data as { txs?: unknown }).txs : null;
  if (!Array.isArray(txs) || txs.length === 0) return false;
  const deduped = dedupeKeyed(
    txs,
    (tx) => {
      if (!tx || typeof tx !== "object") return null;
      const chain = parseApiNumber((tx as { chain?: unknown }).chain);
      return chain === null ? "anon" : String(chain);
    },
    (tx) => stableFingerprint(tx),
  );
  if (!deduped.ok) return false;
  for (const tx of deduped.rows) {
    if (!tx || typeof tx !== "object") return false;
    const row = tx as { chain?: unknown; volume?: unknown; destinations?: unknown };
    const chain = parseApiNumber(row.chain);
    if (chain === 21 && parseField(row.volume, "usd") === null) return false;
    if (row.volume !== undefined && row.volume !== null && parseField(row.volume, "usd", { allowZero: true }) === null) return false;
    if (row.volume === null || row.volume === "") return false;
    if (!Array.isArray(row.destinations) || row.destinations.length === 0) return false;
    const destDeduped = dedupeKeyed(
      row.destinations,
      (dest) => {
        if (!dest || typeof dest !== "object") return null;
        const chain = parseApiNumber((dest as { chain?: unknown }).chain);
        return chain === null ? null : String(chain);
      },
      (dest) => String(parseField((dest as { volume?: unknown }).volume, "usd", { allowZero: true })),
    );
    if (!destDeduped.ok) return false;
    for (const dest of destDeduped.rows) {
      if (!dest || typeof dest !== "object") return false;
      if (parseField((dest as { volume?: unknown }).volume, "usd", { allowZero: true }) === null) return false;
    }
  }
  return true;
}

function protocolSeriesComplete(data: unknown, slug: string): boolean {
  if (!data || typeof data !== "object") return false;
  const record = data as {
    currentChainTvls?: Record<string, unknown>;
    chainTvls?: Record<string, { tvl?: unknown } | undefined>;
  };
  if (parseField(record.currentChainTvls?.Sui, "usd") === null) return false;
    if (!historyCovers(record.chainTvls?.Sui?.tvl, PROTOCOL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS)) return false;
    const suiSeries = record.chainTvls?.Sui?.tvl;
    if (Array.isArray(suiSeries)) {
      const deduped = dedupeKeyed(
        suiSeries,
        (row) => String(parseApiNumber((row as { date?: unknown }).date) ?? ""),
        (row) => String(parseField((row as { totalLiquidityUSD?: unknown }).totalLiquidityUSD, "usd")),
      );
      if (!deduped.ok) return false;
    }
  if (LENDING_PROTOCOL_SLUGS.has(slug)) {
    if (parseField(record.currentChainTvls?.["Sui-borrowed"], "usd") === null) return false;
    if (!historyCovers(record.chainTvls?.["Sui-borrowed"]?.tvl, PROTOCOL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS)) return false;
  }
  return true;
}

function poolCoinTypes(bundle: FetchBundle | undefined): string[] {
  const coins = new Set<string>([SUI_COIN_TYPE, USDC_COIN_TYPE]);
  if (!bundle) return [...coins];
  if (bundle.naviPools.ok) {
    for (const pool of bundle.naviPools.data.data ?? []) {
      const coin = normalizeCoinType((pool as { token?: { coinType?: string }; coinType?: string }).token?.coinType ?? (pool as { coinType?: string }).coinType);
      if (coin) coins.add(coin);
    }
  }
  const h2hCoins = new Set<string>();
  if (bundle.yields.ok) {
    for (const row of bundle.yields.data.data ?? []) {
      if (row.chain !== "Sui") continue;
      if (!(REQUIRED_YIELD_PROJECTS as readonly string[]).includes(row.project)) continue;
      const coin = normalizeCoinType(row.underlyingTokens?.[0] ?? null);
      if (coin) h2hCoins.add(coin);
    }
  }
  if (bundle.onchainPools.ok) {
    for (const pool of bundle.onchainPools.data.pools ?? []) {
      const coin = normalizeCoinType(pool.coin_type);
      if (coin && (h2hCoins.size === 0 || h2hCoins.has(coin))) coins.add(coin);
    }
  }
  return [...coins];
}

function coinPricesComplete(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const entries = Object.entries(data as Record<string, unknown>);
  if (entries.length === 0) return false;
  const byCanonical = new Map<string, number>();
  let suiPrice: number | null = null;
  let usdcPrice: number | null = null;
  let usdsuiPrice: number | null = null;
  for (const [key, raw] of entries) {
    const price = parseField(raw, "price");
    if (price === null) return false;
    const canonical = normalizeCoinType(key) ?? key;
    const previous = byCanonical.get(canonical);
    if (previous !== undefined && Math.abs(previous - price) / Math.max(previous, price) > PRICE_ALIAS_TOLERANCE) return false;
    byCanonical.set(canonical, price);
    if (isSuiPriceKey(key)) {
      if (suiPrice !== null && Math.abs(suiPrice - price) / Math.max(suiPrice, price) > PRICE_ALIAS_TOLERANCE) return false;
      suiPrice = price;
    }
    if (isUsdcPriceKey(key)) usdcPrice = price;
    if ((normalizeCoinType(key) ?? key) === USDSUI_COIN_TYPE) usdsuiPrice = price;
  }
  // SUI, USDC, and USDSUI are hard requirements. Other pool coins may fall back per coin.
  return suiPrice !== null && usdcPrice !== null && usdsuiPrice !== null;
}

export function staticRequiredMembers(key: string): string[] {
  let ids: string[] = [];
  if (key === "chains") ids = ["Sui"];
  else if (key === "fees" || key === "revenue") ids = [...REQUIRED_PROTOCOL_SLUGS];
  else if (key === "yields") ids = [...REQUIRED_YIELD_POOL_IDS];
  else if (key === "naviPools") ids = [...REQUIRED_NAVI_POOL_SYMBOLS];
  else if (key === "onchainPools") ids = [...REQUIRED_ONCHAIN_POOL_IDS];
  else if (key === "coinPrices") ids = [...REQUIRED_PRICE_COINS];
  else if (key === "graphqlPools") ids = [...REQUIRED_GRAPHQL_POOL_IDS];
  else if (key === "voloVaults") ids = [...REQUIRED_VOLO_VAULT_IDS];
  else if (key.startsWith("protocol:")) ids = [key];
  return applyRequiredIdOverrides(ids.map((id) => (id.startsWith(`${key}:`) ? id : `${key}:${id}`))).map((id) =>
    id.startsWith(`${key}:`) ? id.slice(key.length + 1) : id,
  );
}

export function presentRequiredMembers(key: string, data: unknown): string[] {
  const required = staticRequiredMembers(key);
  if (!required.length) return [];
  if (key === "naviPools") {
    const rows = data && typeof data === "object" ? (data as { data?: Array<{ token?: { symbol?: string } }> }).data : null;
    if (!Array.isArray(rows)) return [];
    const ids = new Set(rows.filter((row) => row && typeof row === "object").map((row) => String((row as { id?: unknown }).id ?? "")));
    return required.filter((id) => ids.has(id));
  }
  if (key === "coinPrices") {
    if (!data || typeof data !== "object") return [];
    const keys = Object.keys(data as Record<string, unknown>);
    return required.filter((coin) => keys.some((alias) => (normalizeCoinType(alias) ?? alias) === coin || (coin === SUI_COIN_TYPE && isSuiPriceKey(alias)) || (coin === USDC_COIN_TYPE && isUsdcPriceKey(alias))));
  }
  if (key === "chains" && Array.isArray(data)) {
    return data.some((row) => row && typeof row === "object" && (row as { name?: unknown }).name === "Sui") ? ["Sui"] : [];
  }
  if ((key === "fees" || key === "revenue")) {
    const rows = overviewRows(data) ?? [];
    const slugs = new Set(rows.filter((row) => row && typeof row === "object").map((row) => String(row.slug ?? "")));
    return required.filter((slug) => slugs.has(slug));
  }
  if (key === "yields") {
    const rows = data && typeof data === "object" ? (data as { data?: Array<{ chain?: string; pool?: string }> }).data : null;
    if (!Array.isArray(rows)) return [];
    const pools = new Set(rows.filter((row) => row && row.chain === "Sui").map((row) => String(row.pool ?? "")));
    return required.filter((pool) => pools.has(pool));
  }
  if (key === "onchainPools") {
    const pools = data && typeof data === "object" ? (data as { pools?: Array<{ protocol_id?: string; symbol?: string }> }).pools : null;
    if (!Array.isArray(pools)) return [];
    const ids = new Set(pools.map((pool) => `${String(pool.protocol_id ?? "")}:${String(pool.symbol ?? "")}`));
    return required.filter((id) => ids.has(id));
  }
  if (key === "graphqlPools") {
    const nodes = (data as { data?: { address?: { dynamicFields?: { nodes?: Array<{ value?: { json?: { id?: unknown } } }> } } } })?.data?.address?.dynamicFields?.nodes;
    if (!Array.isArray(nodes)) return [];
    const ids = new Set(nodes.map((node) => String(node.value?.json?.id ?? "")));
    return required.filter((id) => ids.has(id));
  }
  if (key === "voloVaults") {
    const rows = data && typeof data === "object" ? (data as { data?: Array<{ id?: unknown }> }).data : null;
    if (!Array.isArray(rows)) return [];
    const ids = new Set(rows.map((row) => String(row.id ?? "")));
    return required.filter((id) => ids.has(id));
  }
  return required;
}

export function missingStaticRequiredMembers(key: string, data: unknown, delisted: string[] = []): string[] {
  const present = new Set(presentRequiredMembers(key, data));
  const retired = new Set(delisted);
  return staticRequiredMembers(key).filter((member) => !present.has(member) && !retired.has(`${key}:${member}`));
}

export function requiredMembersFor(key: string, data: unknown, bundle?: FetchBundle): string[] {
  if (key === "chains" && Array.isArray(data)) {
    return data.some((row) => row && typeof row === "object" && (row as { name?: unknown }).name === "Sui") ? ["Sui"] : [];
  }
  if ((key === "fees" || key === "revenue") && overviewRows(data)) {
    return [...REQUIRED_PROTOCOL_SLUGS];
  }
  if (key === "yields") {
    const rows = data && typeof data === "object" ? (data as { data?: Array<{ chain?: string; project?: string }> }).data : null;
    if (!Array.isArray(rows)) return [];
    return [...new Set(rows.filter((row) => row && row.chain === "Sui").map((row) => String(row.project)).filter((project) => (REQUIRED_YIELD_PROJECTS as readonly string[]).includes(project)))];
  }
  if (key === "naviPools") {
    const rows = data && typeof data === "object" ? (data as { data?: Array<{ id?: unknown; token?: { symbol?: string } }> }).data : null;
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((row) => (CORE_NAVI_REQUIRED_SYMBOLS as readonly string[]).includes(String(row.token?.symbol ?? "").toUpperCase()))
      .map((row) => String(row.id));
  }
  if (key === "onchainPools") {
    const pools = data && typeof data === "object" ? (data as { pools?: Array<{ protocol_id?: string; coin_type?: string | null; symbol?: string }> }).pools : null;
    if (!Array.isArray(pools)) return [];
    return [...new Set(pools.map((pool) => String(pool.protocol_id ?? "")).filter(Boolean))];
  }
  if (key === "coinPrices") return poolCoinTypes(bundle);
  if (key === "voloVaults") {
    const rows = data && typeof data === "object" ? (data as { data?: Array<{ id?: unknown }> }).data : null;
    return Array.isArray(rows) ? rows.map((row) => String(row.id ?? "")) : [];
  }
  if (key === "merklOpportunities" && Array.isArray(data)) return data.map((row) => String((row as { id?: unknown }).id ?? ""));
  if (key === "merklCampaigns" && Array.isArray(data)) return data.map((row) => String((row as { campaignId?: unknown }).campaignId ?? ""));
  if (key === "graphqlPools") {
    const nodes = (data as { data?: { address?: { dynamicFields?: { nodes?: Array<{ value?: { json?: { id?: unknown } } }> } } } })?.data?.address?.dynamicFields?.nodes;
    return Array.isArray(nodes) ? nodes.map((node) => String(node.value?.json?.id ?? "")) : [];
  }
  if (key.startsWith("protocol:")) return [key];
  return [key];
}

function naviPoolAmountsValid(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const item = row as {
    totalSupplyAmount?: unknown;
    borrowedAmount?: unknown;
    oracle?: { price?: unknown };
    token?: { decimals?: unknown; price?: unknown };
  };
  const decimals = parseApiNumber(item.token?.decimals);
  const supplyRaw = parseApiNumber(item.totalSupplyAmount);
  const borrowRaw = parseApiNumber(item.borrowedAmount);
  const price = apiField(item.oracle?.price ?? item.token?.price, "price");
  if (decimals === null || decimals < 0 || decimals > 18 || supplyRaw === null || borrowRaw === null || price === null) return false;
  if (supplyRaw <= 0 || borrowRaw < 0) return false;
  const scale = 10 ** decimals;
  const supplyTokens = supplyRaw / scale;
  const borrowTokens = borrowRaw / scale;
  const symbol = String((row as { token?: { symbol?: string } }).token?.symbol ?? "").toUpperCase();
  const live = LIVE_TOKEN_SUPPLY[symbol];
  const tokenCap = live ? live * TOKEN_BOUND_MULTIPLE : FIELD_BOUNDS_TOKEN_MAX;
  const rawCap = tokenCap * scale;
  if (supplyRaw >= rawCap || borrowRaw >= rawCap) return false;
  if (supplyTokens >= tokenCap || borrowTokens >= tokenCap) return false;
  if (parseField(supplyTokens, "token") === null || parseField(borrowTokens, "borrow") === null) return false;
  if (parseField(supplyTokens * price, "usd") === null || parseField(borrowTokens * price, "usd", { allowZero: true }) === null) return false;
  return true;
}

function sourceIsInvalid(key: string, result: FetchResult<unknown>, context: SourceValidationContext = {}): boolean {
  if (!result.ok) return false;
  const data = result.data;
  if (data == null) return true;
  if ((result.droppedRequired?.length ?? 0) > 0) return true;
  if ((result.malformedCount ?? 0) > 0) return true;
  if (missingStaticRequiredMembers(key, data, context.delisted).length > 0) return true;
  if (secondaryFieldsInvalid(key, data)) return true;

  if (key === "chains") {
    if (!Array.isArray(data) || data.length === 0) return true;
    const deduped = dedupeKeyed(
      data,
      (row) => (row && typeof row === "object" ? String((row as { name?: unknown }).name ?? "") : null),
      (row) => String(parseField((row as { tvl?: unknown }).tvl, "usd")),
    );
    if (!deduped.ok) return true;
    if (deduped.rows.some((row) => {
      const tvl = (row as { tvl?: unknown }).tvl;
      return parseField(tvl, "usd", { allowZero: true }) === null;
    })) return true;
    const sui = deduped.rows.find((row) => row && typeof row === "object" && (row as { name?: unknown }).name === "Sui") as { tvl?: unknown } | undefined;
    return !sui || parseField(sui.tvl, "usd") === null;
  }
  if (key === "historicalChainTvl") {
    return !historyCovers(data, HISTORICAL_CHAIN_TVL_30D_MIN_COVERAGE_DAYS) || !historyCovers(data, HISTORICAL_CHAIN_TVL_7D_MIN_COVERAGE_DAYS);
  }
  if (key === "stablecoins") {
    if (!historyCovers(data, STABLECOIN_30D_MIN_COVERAGE_DAYS)) return true;
    if (!Array.isArray(data) || data.some((row) => {
      const point = historyValue(row, "usd");
      return !point || point.value === 0;
    })) return true;
    return false;
  }
  if (key === "fees" || key === "revenue") return !overviewHasRequiredRows(data);
  if (key === "yields") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows) || rows.length === 0) return true;
    if (rows.some((row) => !row || typeof row !== "object" || Object.keys(row as object).length === 0)) return true;
    if (rows.some((row) => {
      if (!row || typeof row !== "object") return true;
      const tvl = (row as { tvlUsd?: unknown }).tvlUsd;
      return tvl !== undefined && tvl !== null && parseField(tvl, "usd", { allowZero: true }) === null;
    })) return true;
    const suiRows = rows.filter((row) => row && typeof row === "object" && (row as { chain?: unknown }).chain === "Sui");
    const deduped = dedupeKeyed(
      suiRows,
      (row) => String((row as { pool?: unknown }).pool ?? ""),
      (row) => stableFingerprint({
        project: (row as { project?: unknown }).project,
        tvlUsd: parseField((row as { tvlUsd?: unknown }).tvlUsd, "usd"),
        symbol: (row as { symbol?: unknown }).symbol,
      }),
    );
    if (!deduped.ok) return true;
    const seen = new Set<string>();
    for (const row of deduped.rows) {
      const item = row as { project?: unknown; tvlUsd?: unknown };
      if (item.tvlUsd !== undefined && item.tvlUsd !== null && parseField(item.tvlUsd, "usd", { allowZero: true }) === null) return true;
      if (!(REQUIRED_YIELD_PROJECTS as readonly string[]).includes(String(item.project))) continue;
      if (parseField(item.tvlUsd, "usd") === null) return true;
      seen.add(String(item.project));
    }
    return REQUIRED_YIELD_PROJECTS.some((project) => !seen.has(project));
  }
  if (key === "naviPools") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows) || rows.length === 0) return true;
    const deduped = dedupeKeyed(
      rows,
      (row) => String((row as { id?: unknown }).id ?? ""),
      (row) => stableFingerprint({
        supply: apiField((row as { totalSupplyAmount?: unknown }).totalSupplyAmount, "native"),
        borrow: apiField((row as { borrowedAmount?: unknown }).borrowedAmount, "native", { allowZero: true }),
        price: apiField((row as { oracle?: { price?: unknown } }).oracle?.price, "price"),
      }),
    );
    if (!deduped.ok) return true;
    return deduped.rows.some((row) => !naviPoolAmountsValid(row));
  }
  if (key === "bridgeAggregators") {
    if (!data || typeof data !== "object") return true;
    const record = data as { total7d?: unknown; total30d?: unknown; protocols?: Array<{ slug?: unknown; total7d?: unknown }> };
    if (parseField(record.total7d, "usd") === null || parseField(record.total30d, "usd") === null) return true;
    if (Array.isArray(record.protocols)) {
      const deduped = dedupeKeyed(
        record.protocols,
        (row) => String(row.slug ?? ""),
        (row) => String(parseField(row.total7d, "usd")),
      );
      if (!deduped.ok) return true;
    }
    return false;
  }
  if (key === "suiPrice") {
    const coins = data && typeof data === "object" ? (data as { coins?: Record<string, unknown> }).coins : null;
    const sui = coins?.["coingecko:sui"];
    if (!sui || typeof sui !== "object" || parseField((sui as { price?: unknown }).price, "price") === null) return true;
    const alias = coins?.["coingecko:SUI"];
    if (alias && typeof alias === "object") {
      const aliasPrice = parseField((alias as { price?: unknown }).price, "price");
      if (aliasPrice === null || aliasPrice !== parseField((sui as { price?: unknown }).price, "price")) return true;
    }
    return false;
  }
  if (key === "suiPct1d" || key === "suiPct7d") {
    const coins = data && typeof data === "object" ? (data as { coins?: Record<string, unknown> }).coins : null;
    const pct = parseField(coins?.["coingecko:sui"], "pct");
    if (pct === null) return true;
    if (coins?.["coingecko:SUI"] !== undefined && parseField(coins["coingecko:SUI"], "pct") !== pct) return true;
    return false;
  }
  if (key === "wormhole7d" || key === "wormhole30d") return !wormholeComplete(data);
  if (key === "onchainPools") {
    const pools = data && typeof data === "object" ? (data as { pools?: unknown }).pools : null;
    if (!Array.isArray(pools) || pools.length === 0) return true;
    const deduped = dedupeKeyed(
      pools,
      (pool) => {
        const row = pool as { protocol_id?: unknown; coin_type?: unknown; symbol?: unknown };
        return `${String(row.protocol_id ?? "")}:${normalizeCoinType(String(row.coin_type ?? "")) ?? String(row.symbol ?? "")}`;
      },
      (pool) => stableFingerprint({
        supplied: parseField((pool as { supplied_native?: unknown }).supplied_native, "native"),
        borrowed: parseField((pool as { borrowed_native?: unknown }).borrowed_native, "native"),
      }),
    );
    if (!deduped.ok) return true;
    const seen = new Set<string>();
    for (const pool of deduped.rows) {
      if (!pool || typeof pool !== "object") return true;
      const row = pool as { protocol_id?: unknown; supplied_native?: unknown; borrowed_native?: unknown };
      if (typeof row.protocol_id === "string") seen.add(row.protocol_id);
      const supplied = parseField(row.supplied_native, "native");
      const borrowed = parseField(row.borrowed_native, "native", { allowZero: true });
      // An empty optional reserve with zero supply and zero borrow is not a displayed pool.
      if (row.supplied_native === 0 && row.borrowed_native === 0) continue;
      if (supplied === null || borrowed === null) return true;
    }
    return REQUIRED_ONCHAIN_PROTOCOLS.some((protocol) => !seen.has(protocol));
  }
  if (key === "coinPrices") return !coinPricesComplete(data);
  if (key === "naviStats") {
    const inner = data && typeof data === "object" ? (data as { data?: { tvl?: unknown; userAmount?: unknown; totalBorrowUsd?: unknown } }).data : null;
    if (!inner) return true;
    if (parseField(inner.tvl, "usd") === null || parseField(inner.userAmount, "count") === null) return true;
    if (inner.totalBorrowUsd !== undefined && parseField(inner.totalBorrowUsd, "usd") === null) return true;
    const alias = (inner as { tvlUsd?: unknown }).tvlUsd;
    if (alias !== undefined && parseField(alias, "usd") !== parseField(inner.tvl, "usd")) return true;
    return false;
  }
  if (key === "graphqlUsers") {
    const inner = data && typeof data === "object" ? (data as { data?: Record<string, unknown> }).data : null;
    const navi = inner?.naviStorage as { asMoveObject?: { contents?: { json?: { user_info?: { size?: unknown } } } } } | undefined;
    const suilend = inner?.suilendMarket as { asMoveObject?: { contents?: { json?: { obligations?: { size?: unknown } } } } } | undefined;
    const naviSize = apiField(navi?.asMoveObject?.contents?.json?.user_info?.size, "count");
    const suilendSize = apiField(suilend?.asMoveObject?.contents?.json?.obligations?.size, "count");
    if (naviSize === null || suilendSize === null) return true;
    const alias = (navi?.asMoveObject?.contents?.json?.user_info as { sizeAlias?: unknown } | undefined)?.sizeAlias;
    if (alias !== undefined && parseField(alias, "count") !== naviSize) return true;
    return false;
  }
  if (key === "graphqlPools") {
    const nodes = (data as { data?: { address?: { dynamicFields?: { nodes?: unknown } } } })?.data?.address?.dynamicFields?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0) return true;
    const deduped = dedupeKeyed(
      nodes,
      (node) => String((node as { value?: { json?: { id?: unknown } } }).value?.json?.id ?? ""),
      (node) => stableFingerprint((node as { value?: { json?: unknown } }).value?.json ?? null),
    );
    if (!deduped.ok) return true;
    return deduped.rows.some((node) => {
      const json = (node as { value?: { json?: { id?: unknown; supply_balance?: { user_state?: { size?: unknown } }; borrow_balance?: { user_state?: { size?: unknown } } } } }).value?.json;
      if (!json || json.id === undefined) return true;
      return apiField(json.supply_balance?.user_state?.size, "count") === null
        || apiField(json.borrow_balance?.user_state?.size, "count") === null;
    });
  }
  if (key === "voloVaults") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows) || rows.length === 0) return true;
    const deduped = dedupeKeyed(
      rows,
      (row) => String((row as { id?: unknown }).id ?? ""),
      (row) => String(parseField((row as { totalStakedUsd?: unknown }).totalStakedUsd, "usd")),
    );
    if (!deduped.ok) return true;
    return deduped.rows.some((row) => parseField((row as { totalStakedUsd?: unknown }).totalStakedUsd, "usd") === null);
  }
  if (key === "dexs") {
    const record = data && typeof data === "object" ? (data as { total24h?: unknown; total7d?: unknown; change_7d?: unknown; change_1d?: unknown; protocols?: Array<{ slug?: unknown; total24h?: unknown }> }) : null;
    if (!record || parseField(record.total24h, "usd") === null || parseField(record.total7d, "usd") === null || parseField(record.change_7d, "pct") === null) return true;
    if (record.change_7d !== undefined && record.change_7d !== null && parseField(record.change_7d, "pct") === null) return true;
    if (record.change_1d !== undefined && record.change_1d !== null && parseField(record.change_1d, "pct") === null) return true;
    if (Array.isArray(record.protocols)) {
      const keyed = record.protocols.filter((row) => typeof row.slug === "string" && row.slug);
      const deduped = dedupeKeyed(keyed, (row) => String(row.slug), (row) => String(parseField(row.total24h, "usd")));
      if (!deduped.ok) return true;
    }
    return false;
  }
  if (key === "merklOpportunities") {
    if (!Array.isArray(data) || data.length === 0) return true;
    const deduped = dedupeKeyed(
      data,
      (row) => String((row as { id?: unknown }).id ?? ""),
      (row) => stableFingerprint({
        apr: parseField((row as { apr?: unknown }).apr, "pct") ?? parseField((row as { apr?: unknown }).apr, "ratio"),
        tvl: parseField((row as { tvl?: unknown }).tvl, "usd"),
        daily: parseField((row as { dailyRewards?: unknown }).dailyRewards, "usd"),
      }),
    );
    if (!deduped.ok) return true;
    return deduped.rows.some((row) => {
      const item = row as { apr?: unknown; tvl?: unknown; dailyRewards?: unknown };
      const aprOk = parseField(item.apr, "pct") !== null || parseField(item.apr, "ratio") !== null;
      return !aprOk || parseField(item.tvl, "usd") === null || (item.dailyRewards !== undefined && parseField(item.dailyRewards, "usd") === null);
    });
  }
  if (key === "merklCampaigns") {
    if (!Array.isArray(data) || data.length === 0) return true;
    const deduped = dedupeKeyed(
      data,
      (row) => String((row as { campaignId?: unknown }).campaignId ?? ""),
      (row) => stableFingerprint({
        amount: parseField((row as { amount?: unknown }).amount, "native"),
        daily: (row as { dailyRewards?: unknown }).dailyRewards,
      }),
    );
    if (!deduped.ok) return true;
    return deduped.rows.some((row) => {
      const item = row as { amount?: unknown; dailyRewards?: unknown; apr?: unknown };
      if (apiField(item.amount, "native") === null) return true;
      if (item.dailyRewards !== undefined && item.dailyRewards !== null && parseField(item.dailyRewards, "usd") === null) return true;
      if (item.apr !== undefined && item.apr !== null && parseField(item.apr, "pct") === null && parseField(item.apr, "ratio") === null) return true;
      return false;
    });
  }
  if (key.startsWith("protocol:")) return !protocolSeriesComplete(data, key.slice("protocol:".length));
  return false;
}

/**
 * Shape-valid HTTP 200 can still be incomplete. Missing required rows, nested
 * objects, history coverage, or invalid values mark the source unavailable
 * rather than live.
 */
export function sourceIsIncomplete(key: string, result: FetchResult<unknown>, context: SourceValidationContext = {}): boolean {
  try {
    return sourceIsInvalid(key, result, context);
  } catch {
    return true;
  }
}

export function sourceIsEmpty(key: string, result: FetchResult<unknown>): boolean {
  return sourceIsIncomplete(key, result);
}

export function registryStatus(
  bundle: FetchBundle,
  staleKeys: string[] = [],
  previousMembers?: SourceMembership,
  delisted: string[] = [],
  alreadyValidated = false,
): { healthy: boolean; failed: string[] } {
  const stale = new Set(staleKeys);
  const failed: string[] = [];
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = resultFor(bundle, key);
    const incomplete = !alreadyValidated && result?.ok === true && sourceIsIncomplete(key, result, { bundle, previousMembers, delisted });
    if (!result || !result.ok || incomplete || stale.has(key)) failed.push(key);
  }
  return { healthy: failed.length === 0, failed };
}

export function collectMembership(bundle: FetchBundle): SourceMembership {
  const members: SourceMembership = {};
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = resultFor(bundle, key);
    if (result?.ok) members[key] = requiredMembersFor(key, result.data, bundle);
  }
  return members;
}

export function canonicalizePriceMap(data: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!data || typeof data !== "object") return out;
  for (const [key, raw] of Object.entries(data as Record<string, unknown>)) {
    const price = parseField(raw, "price");
    const canonical = normalizeCoinType(key);
    if (price === null || !canonical) continue;
    out[canonical] = price;
  }
  return out;
}

function dedupeSourceData(key: string, data: unknown): unknown {
  if (key === "chains" && Array.isArray(data)) {
    const deduped = dedupeKeyed(
      data,
      (row) => (row && typeof row === "object" ? String((row as { name?: unknown }).name ?? "") : null),
      (row) => String(parseField((row as { tvl?: unknown }).tvl, "usd")),
    );
    return deduped.ok ? deduped.rows : data;
  }
  if ((key === "historicalChainTvl" || key === "stablecoins") && Array.isArray(data)) {
    const deduped = dedupeKeyed(
      data,
      (row) => {
        const point = historyValue(row, "usd");
        return point ? String(point.date) : parseApiNumber((row as { date?: unknown }).date)?.toString() ?? null;
      },
      (row) => stableFingerprint(historyValue(row, "usd")),
    );
    return deduped.ok ? deduped.rows : data;
  }
  if ((key === "fees" || key === "revenue") && data && typeof data === "object") {
    const protocols = overviewRows(data);
    if (!protocols) return data;
    const deduped = dedupeKeyed(
      protocols.filter((row) => typeof row.slug === "string"),
      (row) => String(row.slug),
      (row) => String(parseField(row.total30d, "usd")),
    );
    return deduped.ok ? { ...(data as object), protocols: deduped.rows } : data;
  }
  if (key === "yields" && data && typeof data === "object") {
    const rows = (data as { data?: unknown }).data;
    if (!Array.isArray(rows)) return data;
    const deduped = dedupeKeyed(
      rows,
      (row) => String((row as { pool?: unknown }).pool ?? ""),
      (row) => stableFingerprint(row),
    );
    return deduped.ok ? { ...(data as object), data: deduped.rows } : data;
  }
  if (key === "naviPools" && data && typeof data === "object") {
    const rows = (data as { data?: unknown }).data;
    if (!Array.isArray(rows)) return data;
    const deduped = dedupeKeyed(rows, (row) => String((row as { id?: unknown }).id ?? ""), (row) => stableFingerprint(row));
    return deduped.ok ? { ...(data as object), data: deduped.rows } : data;
  }
  if (key === "voloVaults" && data && typeof data === "object") {
    const rows = (data as { data?: unknown }).data;
    if (!Array.isArray(rows)) return data;
    const deduped = dedupeKeyed(rows, (row) => String((row as { id?: unknown }).id ?? ""), (row) => stableFingerprint(row));
    return deduped.ok ? { ...(data as object), data: deduped.rows } : data;
  }
  if ((key === "merklOpportunities" || key === "merklCampaigns") && Array.isArray(data)) {
    const deduped = dedupeKeyed(
      data,
      (row) => String((row as { id?: unknown; campaignId?: unknown }).id ?? (row as { campaignId?: unknown }).campaignId ?? ""),
      (row) => stableFingerprint(row),
    );
    return deduped.ok ? deduped.rows : data;
  }
  if ((key === "wormhole7d" || key === "wormhole30d") && data && typeof data === "object") {
    const txs = (data as { txs?: unknown }).txs;
    if (!Array.isArray(txs)) return data;
    const deduped = dedupeKeyed(
      txs,
      (tx) => String(parseApiNumber((tx as { chain?: unknown }).chain) ?? "anon"),
      (tx) => stableFingerprint(tx),
    );
    return deduped.ok ? { ...(data as object), txs: deduped.rows } : data;
  }
  return data;
}

/** Turn empty or invalid successful payloads into failures before they are scored or saved. */
export function rejectEmptySources(bundle: FetchBundle, previousMembers?: SourceMembership, delisted: string[] = []): FetchBundle {
  const next: FetchBundle = { ...bundle, protocols: { ...bundle.protocols } };
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = resultFor(next, key);
    if (!result || !result.ok) continue;
    if (sourceIsIncomplete(key, result, { bundle: next, previousMembers, delisted })) {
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
      continue;
    }
    const deduped = key === "coinPrices" ? canonicalizePriceMap(result.data) : dedupeSourceData(key, result.data);
    const updated = { ...result, data: deduped };
    if (key.startsWith("protocol:")) {
      next.protocols[key.slice("protocol:".length)] = updated as FetchBundle["protocols"][string];
    } else {
      (next as unknown as Record<string, unknown>)[key] = updated;
    }
  }
  return next;
}
