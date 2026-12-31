export function mergeCoinPrices(
  fresh: Record<string, number> | null | undefined,
  lastGood: Record<string, number> | null | undefined,
): { prices: Record<string, number>; complete: boolean; merged: boolean } {
  const freshPrices = fresh && typeof fresh === "object" ? fresh : {};
  const saved = lastGood && typeof lastGood === "object" ? lastGood : {};
  const freshCount = Object.keys(freshPrices).length;
  const savedCount = Object.keys(saved).length;
  if (freshCount === 0) {
    return { prices: { ...saved }, complete: false, merged: savedCount > 0 };
  }
  if (savedCount > 0 && freshCount < savedCount) {
    return { prices: { ...saved, ...freshPrices }, complete: false, merged: true };
  }
  return { prices: { ...freshPrices }, complete: true, merged: false };
}

export function isPersistablePriceMap(
  prices: unknown,
  previousCount: number,
): prices is Record<string, number> {
  if (!prices || typeof prices !== "object") return false;
  const count = Object.keys(prices as Record<string, number>).length;
  if (count === 0) return false;
  if (previousCount > 0 && count < previousCount) return false;
  return true;
}
