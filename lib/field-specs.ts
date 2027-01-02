import { parseApiNumber } from "./finite";
import { normalizeCoinType } from "./user-index/symbols";

export interface FieldSpec {
  source: string;
  field: string;
  benignOptional?: boolean;
}

export const FIELD_SPECS: FieldSpec[] = [
  { source: "naviStats", field: "averageUtilization" },
  { source: "naviStats", field: "interactionUserAmount" },
  { source: "yields", field: "apy", benignOptional: true },
  { source: "yields", field: "apyBase", benignOptional: true },
  { source: "yields", field: "project" },
  { source: "yields", field: "symbol" },
  { source: "onchainPools", field: "decimals" },
  { source: "onchainPools", field: "coin_type" },
  { source: "merklOpportunities", field: "status" },
  { source: "merklOpportunities", field: "apr" },
  { source: "merklOpportunities", field: "tvl" },
  { source: "merklOpportunities", field: "dailyRewards" },
  { source: "merklCampaigns", field: "startTimestamp" },
  { source: "merklCampaigns", field: "endTimestamp" },
  { source: "merklCampaigns", field: "apr" },
  { source: "merklCampaigns", field: "dailyRewards" },
  { source: "naviStats", field: "tvl" },
  { source: "naviStats", field: "userAmount" },
  { source: "yields", field: "tvlUsd" },
  { source: "yields", field: "apyReward", benignOptional: true },
  { source: "dexs", field: "total24h" },
  { source: "bridgeAggregators", field: "total7d" },
  { source: "bridgeAggregators", field: "total30d" },
  { source: "voloVaults", field: "totalStakedUsd" },
  { source: "onchainPools", field: "supplied_native" },
  { source: "onchainPools", field: "borrowed_native" },
  { source: "onchainPools", field: "available_native" },
  { source: "naviStats", field: "maxApy" },
  { source: "merklOpportunities", field: "totalApr" },
  { source: "naviPools", field: "coinType" },
  { source: "voloVaults", field: "coinType" },
  { source: "historicalChainTvl", field: "date" },
  { source: "stablecoins", field: "date" },
  { source: "voloVaults", field: "coinPrice" },
  { source: "voloVaults", field: "totalShares" },
  { source: "dexs", field: "total30d" },
  { source: "bridgeAggregators", field: "total24h" },
];

const MERKL_STATUS = new Set(["LIVE", "SOON", "PAST", "NONE"]);

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function bounded(value: unknown, min: number, max: number, allowZero: boolean): boolean {
  const parsed = finite(value);
  if (parsed === null) return false;
  if (!allowZero && parsed === 0) return false;
  return parsed >= min && parsed < max;
}

function nonEmpty(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function validMoveType(value: unknown): boolean {
  if (typeof value !== "string" || !value.includes("::")) return false;
  const normalized = normalizeCoinType(value);
  return Boolean(normalized && normalized.includes("::"));
}

/** True when a secondary field the dashboard reads is outside its spec. */
export function secondaryFieldsInvalid(key: string, data: unknown): boolean {
  if (key === "naviStats") {
    const inner = data && typeof data === "object" ? (data as { data?: Record<string, unknown> }).data : null;
    if (!inner) return true;
    if (!bounded(inner.tvl, 0, 1e12, false)) return true;
    const userAmount = finite(inner.userAmount);
    if (userAmount === null || userAmount < 0 || !Number.isInteger(userAmount)) return true;
    if (!bounded(inner.averageUtilization, 0, 1.0000001, true)) return true;
    if (inner.maxApy !== undefined && !bounded(inner.maxApy, 0, 1000, true)) return true;
    const users = finite(inner.interactionUserAmount);
    return users === null || users < 0 || users >= 1e12 || !Number.isInteger(users);
  }
  if (key === "yields") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows)) return true;
    return rows.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { chain?: unknown; project?: unknown; symbol?: unknown; apy?: unknown; apyBase?: unknown; apyReward?: unknown; tvlUsd?: unknown };
      if (item.chain !== "Sui") return false;
      if (!nonEmpty(item.project) || !nonEmpty(item.symbol)) return true;
      if (["suilend", "fluid-lending", "current"].includes(String(item.project)) && !/^[A-Z0-9][A-Z0-9.-]*$/.test(String(item.symbol))) return true;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(item.project))) return true;
      if (item.project === "text") return true;
      if (item.tvlUsd !== undefined && item.tvlUsd !== null && !bounded(item.tvlUsd, 0, 1e12, true)) return true;
      if (item.apy !== null && item.apy !== undefined && !bounded(item.apy, 0, 1000, true)) return true;
      if (item.apyBase !== null && item.apyBase !== undefined && !bounded(item.apyBase, 0, 1000, true)) return true;
      if (item.apyReward !== null && item.apyReward !== undefined && !bounded(item.apyReward, 0, 1000, true)) return true;
      return false;
    });
  }
  if (key === "onchainPools") {
    const pools = data && typeof data === "object" ? (data as { pools?: unknown }).pools : null;
    if (!Array.isArray(pools)) return true;
    return pools.some((pool) => {
      if (!pool || typeof pool !== "object") return true;
      const row = pool as { decimals?: unknown; coin_type?: unknown; supplied_native?: unknown; borrowed_native?: unknown; available_native?: unknown };
      const decimals = finite(row.decimals);
      if (decimals === null || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return true;
      if (!bounded(row.supplied_native, 0, 1e15, true)) return true;
      if (!bounded(row.borrowed_native, 0, 1e15, true)) return true;
      if (row.available_native !== undefined && !bounded(row.available_native, 0, 1e15, true)) return true;
      return !validMoveType(row.coin_type);
    });
  }
  if (key === "merklOpportunities") {
    if (!Array.isArray(data)) return true;
    return data.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { status?: unknown; apr?: unknown; tvl?: unknown; dailyRewards?: unknown; totalApr?: unknown };
      if (!MERKL_STATUS.has(String(item.status ?? ""))) return true;
      if (!bounded(item.apr, 0, 1000, true)) return true;
      if (!bounded(item.tvl, 0, 1e12, true)) return true;
      if (!bounded(item.dailyRewards, 0, 1e12, true)) return true;
      if (item.totalApr !== undefined && !bounded(item.totalApr, 0, 1000, true)) return true;
      return false;
    });
  }
  if (key === "merklCampaigns") {
    if (!Array.isArray(data)) return true;
    return data.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { startTimestamp?: unknown; endTimestamp?: unknown; apr?: unknown; status?: unknown; dailyRewards?: unknown };
      const start = finite(item.startTimestamp);
      const end = finite(item.endTimestamp);
      if (start === null || start < 1_600_000_000 || start > 2_200_000_000) return true;
      if (end === null || end < 1_600_000_000 || end > 2_200_000_000) return true;
      if (!bounded(item.apr, 0, 1000, true)) return true;
      if (!bounded(item.dailyRewards, 0, 1e12, true)) return true;
      if (item.status !== undefined && item.status !== null && !MERKL_STATUS.has(String(item.status))) return true;
      return false;
    });
  }
  if (key === "voloVaults") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows)) return true;
    return rows.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { coinPrice?: unknown; totalShares?: unknown; totalStakedUsd?: unknown; coinType?: unknown };
      if (!bounded(item.coinPrice, 0, 1e7, false)) return true;
      const shares = parseApiNumber(item.totalShares);
      if (shares === null || shares < 0 || shares >= 1e18) return true;
      if (!bounded(item.totalStakedUsd, 0, 1e12, true)) return true;
      if (item.coinType !== undefined) return !validMoveType(item.coinType);
      return false;
    });
  }
  if (key === "naviPools") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows)) return true;
    return rows.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { coinType?: unknown; token?: { coinType?: unknown } };
      if (item.coinType !== undefined) return !validMoveType(item.coinType);
      if (item.token?.coinType !== undefined) return !validMoveType(item.token.coinType);
      return false;
    });
  }
  if (key === "historicalChainTvl" || key === "stablecoins") {
    if (!Array.isArray(data)) return true;
    return data.some((row) => {
      if (!row || typeof row !== "object") return true;
      const date = Number((row as { date?: unknown }).date);
      return !Number.isFinite(date) || date < 1_400_000_000 || date > 2_200_000_000;
    });
  }
  if (key === "dexs") {
    const record = data && typeof data === "object" ? (data as { total30d?: unknown; total24h?: unknown }) : null;
    return !record || !bounded(record.total30d, 0, 1e12, true) || !bounded(record.total24h, 0, 1e12, true);
  }
  if (key === "bridgeAggregators") {
    const record = data && typeof data === "object" ? (data as { total24h?: unknown; total7d?: unknown; total30d?: unknown }) : null;
    return !record || !bounded(record.total24h, 0, 1e12, true) || !bounded(record.total7d, 0, 1e12, true) || !bounded(record.total30d, 0, 1e12, true);
  }
  return false;
}

export function emptyOverviewRow(row: unknown): boolean {
  if (!row || typeof row !== "object") return true;
  const item = row as { slug?: unknown; name?: unknown };
  return !nonEmpty(item.slug) && !nonEmpty(item.name);
}
