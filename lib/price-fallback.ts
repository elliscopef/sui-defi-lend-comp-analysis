import { normalizeCoinType } from "./user-index/symbols";

export interface PriceMergeResult {
  prices: Record<string, number>;
  staleCoins: string[];
  freshCoins: string[];
  complete: boolean;
  merged: boolean;
}

function canonicalCoin(coin: string): string {
  return normalizeCoinType(coin) ?? coin.trim();
}

function numericPrices(input: Record<string, number> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!input || typeof input !== "object") return out;
  for (const [coin, price] of Object.entries(input)) {
    if (typeof price === "number" && Number.isFinite(price) && price > 0) out[coin] = price;
  }
  return out;
}

export function mergeCoinPrices(
  fresh: Record<string, number> | null | undefined,
  lastGood: Record<string, number> | null | undefined,
): PriceMergeResult {
  const freshPrices = numericPrices(fresh);
  const saved = numericPrices(lastGood);
  const prices: Record<string, number> = { ...saved };
  const freshCoins = Object.keys(freshPrices);
  for (const coin of freshCoins) prices[coin] = freshPrices[coin];
  const freshCanonical = new Set(Object.keys(freshPrices).map(canonicalCoin));
  const staleCoins = Object.keys(saved).filter((coin) => {
    const canonical = canonicalCoin(coin);
    return !freshCanonical.has(canonical) && freshPrices[coin] === undefined;
  });
  return {
    prices,
    staleCoins,
    freshCoins,
    complete: freshCoins.length > 0 && staleCoins.length === 0,
    merged: staleCoins.length > 0,
  };
}

export function isPersistablePriceMap(prices: unknown): prices is Record<string, number> {
  if (!prices || typeof prices !== "object") return false;
  return Object.values(prices as Record<string, number>).some(
    (price) => typeof price === "number" && Number.isFinite(price),
  );
}
