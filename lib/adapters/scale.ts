/** On-chain amount scaling. All helpers return null rather than inventing a value. */

export const SUILEND_WAD = 1e18;
export const CURRENT_DEBT_WAD = 1e18;
export const FLUID_PRICE_SCALE = 1e12;
export const FLUID_VAULT_DEBT_SCALE = 1e9;
export const NAVI_AMOUNT_SCALE = 1e9;

export function toFiniteNumber(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Strict on-chain amount: invalid numeric input throws instead of becoming null. */
export function requireFiniteNumber(raw: unknown, label: string): number {
  if (raw === null || raw === undefined || raw === "") {
    throw new Error(`${label} is missing`);
  }
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label} is invalid`);
  return n;
}

export function scaleByDecimals(
  raw: string | number | null | undefined,
  decimals: number | null | undefined,
): number | null {
  const n = toFiniteNumber(raw);
  if (n === null || decimals === null || decimals === undefined || decimals < 0) return null;
  return n / 10 ** decimals;
}

export function suilendBorrowedNative(
  borrowedWad: string | number | null | undefined,
  decimals: number | null | undefined,
): number | null {
  const n = toFiniteNumber(borrowedWad);
  if (n === null || decimals === null || decimals === undefined) return null;
  return n / SUILEND_WAD / 10 ** decimals;
}

export function currentDebtNative(
  debtWad: string | number | null | undefined,
  decimals: number | null | undefined,
): number | null {
  const n = toFiniteNumber(debtWad);
  if (n === null || decimals === null || decimals === undefined) return null;
  return n / CURRENT_DEBT_WAD / 10 ** decimals;
}

export function fluidLendingAssetsNative(
  supplyRaw: string | number | null | undefined,
  tokenExchangePrice: string | number | null | undefined,
  decimals: number | null | undefined,
): number | null {
  const supply = scaleByDecimals(supplyRaw, decimals);
  const px = toFiniteNumber(tokenExchangePrice);
  if (supply === null || px === null) return null;
  return supply * (px / FLUID_PRICE_SCALE);
}

export function fluidVaultDebtNative(
  totalBorrow: string | number | null | undefined,
): number | null {
  const n = toFiniteNumber(totalBorrow);
  if (n === null) return null;
  return n / FLUID_VAULT_DEBT_SCALE;
}

export function utilizationPct(supplied: number | null, borrowed: number | null): number | null {
  if (supplied === null || borrowed === null) return null;
  if (supplied === 0 && borrowed === 0) return 0;
  if (supplied <= 0) return null;
  return (borrowed / supplied) * 100;
}

export function usdValue(native: number | null, price: number | null): number | null {
  if (native === null || price === null) return null;
  return native * price;
}

export function variancePct(nativeUsd: number | null, llamaUsd: number | null): number | null {
  if (nativeUsd === null || llamaUsd === null || llamaUsd === 0) return null;
  return ((nativeUsd - llamaUsd) / llamaUsd) * 100;
}
