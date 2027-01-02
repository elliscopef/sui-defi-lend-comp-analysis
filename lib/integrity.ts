import { parseApiNumber, parseField } from "./finite";

/** Pure data-integrity helpers required by the PRISM live contract. */

export const YIELDS_PROJECTS = [
  "navi-lending",
  "suilend",
  "fluid-lending",
  "current",
] as const;

export const PROTOCOL_SLUGS = {
  navi: "navi-lending",
  suilend: "suilend",
  fluid: "fluid-lending",
  current: "current-lending",
} as const;

export function yieldsProjectForProtocol(
  protocolId: "navi" | "suilend" | "fluid" | "current",
): string {
  if (protocolId === "current") return "current";
  if (protocolId === "navi") return "navi-lending";
  if (protocolId === "fluid") return "fluid-lending";
  return "suilend";
}

export function protocolIdFromYieldsProject(project: string):
  | "navi"
  | "suilend"
  | "fluid"
  | "current"
  | null {
  if (project === "current") return "current";
  if (project === "current-lending") return null; // slug trap: never match this
  if (project === "navi-lending") return "navi";
  if (project === "suilend") return "suilend";
  if (project === "fluid-lending") return "fluid";
  return null;
}

/** NAVI Open API amounts are always scaled by 1e9, regardless of token.decimals. */
export function scaleNaviAmount(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = parseApiNumber(raw);
  if (n === null || n < 0) return null;
  return n / 1e9;
}

export function naviAmountUsd(
  raw: string | number | null | undefined,
  price: string | number | null | undefined,
): number | null {
  const tokens = scaleNaviAmount(raw);
  const px = parseApiNumber(price);
  if (tokens === null || px === null || px <= 0) return null;
  return tokens * px;
}

export interface ChainTvlPoint {
  date: number;
  totalLiquidityUSD: number;
}

export interface FluidProtocolPayload {
  tvl?: ChainTvlPoint[] | number;
  chainTvls?: {
    Sui?: { tvl?: ChainTvlPoint[] };
    [key: string]: { tvl?: ChainTvlPoint[] } | undefined;
  };
  currentChainTvls?: Record<string, number>;
  change_7d?: number;
  change_1d?: number;
}

/**
 * Fluid is multi-chain. Sui-only TVL and growth MUST come from chainTvls.Sui.tvl[],
 * never from the global tvl series or /protocols change_7d.
 */
export function extractFluidSuiTvl(payload: FluidProtocolPayload): {
  currentTvl: number | null;
  series: ChainTvlPoint[];
  usedGlobal: false;
} {
  const series = payload.chainTvls?.Sui?.tvl ?? [];
  const fromSeries = series.length ? series[series.length - 1]?.totalLiquidityUSD : null;
  const fromCurrent = payload.currentChainTvls?.Sui;
  const currentTvl =
    typeof fromCurrent === "number"
      ? fromCurrent
      : typeof fromSeries === "number"
        ? fromSeries
        : null;
  return { currentTvl, series, usedGlobal: false };
}

export function closestPoint<T extends { date: number }>(
  series: T[],
  targetDate: number,
  maxDiffSec = 3 * 86400,
): T | null {
  if (!series.length) return null;
  let best: T | null = null;
  let bestDiff = Infinity;
  for (const point of series) {
    const diff = Math.abs(point.date - targetDate);
    if (diff < bestDiff) {
      best = point;
      bestDiff = diff;
    }
  }
  if (!best || bestDiff > maxDiffSec) return null;
  return best;
}

export function seriesDeltaPct(
  series: ChainTvlPoint[],
  days: number,
): number | null {
  if (series.length < 2) return null;
  const latest = series[series.length - 1];
  const prev = closestPoint(series, latest.date - days * 86400);
  if (!prev || prev.totalLiquidityUSD === 0) return null;
  return ((latest.totalLiquidityUSD - prev.totalLiquidityUSD) / prev.totalLiquidityUSD) * 100;
}

export interface YieldPoolLike {
  project: string;
  symbol: string;
  apyBase: number | null;
  apyReward: number | null;
}

export interface MerklJoinResult {
  baseApy: number | null;
  incentiveApy: number | null;
  totalApy: number | null;
  incentiveDependencyPct: number | null;
  joinedMerkl: boolean;
}

/**
 * DefiLlama reports Fluid USDC apyReward as 0/null. Join Merkl FLUID_SUI_LENDING APR
 * so Total APY = Base + Merkl Incentive and Incentive Dependency % is accurate.
 */
export function joinMerklToFluidUsdc(
  pool: YieldPoolLike,
  merklFluidUsdcApr: number | null,
): MerklJoinResult {
  const isFluidUsdc =
    pool.project === "fluid-lending" && pool.symbol.toUpperCase() === "USDC";
  const base = pool.apyBase;
  let incentive: number | null;
  let joinedMerkl = false;
  if (isFluidUsdc && merklFluidUsdcApr !== null) {
    incentive = merklFluidUsdcApr;
    joinedMerkl = true;
  } else if (pool.apyReward === null || pool.apyReward === undefined) {
    incentive = null;
  } else {
    incentive = pool.apyReward;
  }
  if (base === null || base === undefined) {
    return {
      baseApy: null,
      incentiveApy: incentive,
      totalApy: null,
      incentiveDependencyPct: null,
      joinedMerkl,
    };
  }
  if (incentive === null) {
    return {
      baseApy: base,
      incentiveApy: null,
      totalApy: null,
      incentiveDependencyPct: null,
      joinedMerkl,
    };
  }
  const total = base + incentive;
  const dependency = total > 0 ? ((incentive ?? 0) / total) * 100 : 0;
  return {
    baseApy: base,
    incentiveApy: incentive,
    totalApy: total,
    incentiveDependencyPct: dependency,
    joinedMerkl,
  };
}

export function classifyAsset(symbol: string):
  | "usdc"
  | "usdsui"
  | "sui"
  | "lst"
  | "btc"
  | "other" {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s === "USDC" || s === "WUSDC" || s === "FUSDC") return "usdc";
  if (s === "USDSUI") return "usdsui";
  if (s === "SUI") return "sui";
  if (["VSUI", "SSUI", "HASUI", "STSUI"].includes(s)) return "lst";
  if (
    ["HBTC", "WBTC", "XBTC", "LBTC", "SVBTC", "YBTCB", "MBTC", "ENZOBTC", "STBTC"].includes(
      s,
    )
  ) {
    return "btc";
  }
  return "other";
}

export function isMainMarketPool(
  protocolId: "navi" | "suilend" | "fluid" | "current",
  poolMeta: string | null | undefined,
): boolean {
  if (protocolId === "suilend") return poolMeta == null;
  if (protocolId === "current") return poolMeta === "MainMarket";
  return true;
}

export function wormholeSuiNetFlow(payload: {
  txs?: Array<{
    chain?: number;
    volume?: string | number;
    destinations?: Array<{ chain?: number; volume?: string | number }>;
  }>;
}): { inbound: number; outbound: number; net: number } {
  let outbound = 0;
  let inbound = 0;
  for (const tx of payload.txs ?? []) {
    if (tx.chain === 21) {
      const volume = parseField(tx.volume, "usd", { allowZero: true });
      if (volume === null) return { inbound: Number.NaN, outbound: Number.NaN, net: Number.NaN };
      outbound += volume;
    }
    for (const dest of tx.destinations ?? []) {
      if (dest.chain === 21) {
        const volume = parseField(dest.volume, "usd", { allowZero: true });
        if (volume === null) return { inbound: Number.NaN, outbound: Number.NaN, net: Number.NaN };
        inbound += volume;
      }
    }
  }
  return { inbound, outbound, net: inbound - outbound };
}
