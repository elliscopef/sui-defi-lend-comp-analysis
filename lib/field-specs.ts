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
  { source: "merklCampaigns", field: "startTimestamp" },
  { source: "merklCampaigns", field: "apr" },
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
    if (!bounded(inner.averageUtilization, 0, 1.0000001, true)) return true;
    const users = finite(inner.interactionUserAmount);
    return users === null || users < 0 || users >= 1e12 || !Number.isInteger(users);
  }
  if (key === "yields") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows)) return true;
    return rows.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { chain?: unknown; project?: unknown; symbol?: unknown; apy?: unknown; apyBase?: unknown };
      if (item.chain !== "Sui") return false;
      if (!nonEmpty(item.project) || !nonEmpty(item.symbol)) return true;
      if (["suilend", "fluid-lending", "current"].includes(String(item.project)) && !/^[A-Z0-9][A-Z0-9.-]*$/.test(String(item.symbol))) return true;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(item.project))) return true;
      if (item.apy !== null && item.apy !== undefined && !bounded(item.apy, 0, 1000, true)) return true;
      if (item.apyBase !== null && item.apyBase !== undefined && !bounded(item.apyBase, 0, 1000, true)) return true;
      return false;
    });
  }
  if (key === "onchainPools") {
    const pools = data && typeof data === "object" ? (data as { pools?: unknown }).pools : null;
    if (!Array.isArray(pools)) return true;
    return pools.some((pool) => {
      if (!pool || typeof pool !== "object") return true;
      const row = pool as { decimals?: unknown; coin_type?: unknown };
      const decimals = finite(row.decimals);
      if (decimals === null || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return true;
      return !validMoveType(row.coin_type);
    });
  }
  if (key === "merklOpportunities") {
    if (!Array.isArray(data)) return true;
    return data.some((row) => !row || typeof row !== "object" || !MERKL_STATUS.has(String((row as { status?: unknown }).status ?? "")));
  }
  if (key === "merklCampaigns") {
    if (!Array.isArray(data)) return true;
    return data.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { startTimestamp?: unknown; apr?: unknown; status?: unknown };
      const start = finite(item.startTimestamp);
      if (start === null || start < 1_600_000_000 || start > 2_200_000_000) return true;
      if (!bounded(item.apr, 0, 1000, true)) return true;
      if (item.status !== undefined && item.status !== null && !MERKL_STATUS.has(String(item.status))) return true;
      return false;
    });
  }
  if (key === "voloVaults") {
    const rows = data && typeof data === "object" ? (data as { data?: unknown }).data : null;
    if (!Array.isArray(rows)) return true;
    return rows.some((row) => {
      if (!row || typeof row !== "object") return true;
      const item = row as { coinPrice?: unknown; totalShares?: unknown };
      if (!bounded(item.coinPrice, 0, 1e7, false)) return true;
      const shares = parseApiNumber(item.totalShares);
      return shares === null || shares < 0 || shares >= 1e18;
    });
  }
  if (key === "dexs") {
    const record = data && typeof data === "object" ? (data as { total30d?: unknown }) : null;
    return !record || !bounded(record.total30d, 0, 1e12, true);
  }
  if (key === "bridgeAggregators") {
    const record = data && typeof data === "object" ? (data as { total24h?: unknown }) : null;
    return !record || !bounded(record.total24h, 0, 1e12, true);
  }
  return false;
}

export function emptyOverviewRow(row: unknown): boolean {
  if (!row || typeof row !== "object") return true;
  const item = row as { slug?: unknown; name?: unknown };
  return !nonEmpty(item.slug) && !nonEmpty(item.name);
}
