/** Normalize a Move coin type or DefiLlama symbol for pool joins. */

const SYMBOL_ALIASES: Record<string, string> = {
  HBTC: "HBTC",
  WBTC: "WBTC",
  SSUI: "SSUI",
  VSUI: "VSUI",
  CERT: "VSUI",
  ENZOBTC: "ENZOBTC",
  SPRINGSUI: "SSUI",
  WETH: "ETH",
};

export function normalizeCoinType(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  if (value.startsWith("0x") || value.startsWith("0X")) value = value.slice(2);
  const parts = value.split("::");
  if (parts.length < 3) return value.toLowerCase();
  const addr = parts[0].replace(/^0+/, "") || "0";
  return `0x${addr.toLowerCase()}::${parts[1]}::${parts[2]}`;
}

export function symbolFromCoinType(coinType: string): string {
  const parts = coinType.split("::");
  return (parts[parts.length - 1] ?? coinType).toUpperCase();
}

export function normalizeSymbol(symbol: string | null | undefined): string | null {
  if (!symbol) return null;
  const compact = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!compact) return null;
  return SYMBOL_ALIASES[compact] ?? compact;
}

export function poolKeyForSymbol(symbol: string): string {
  return normalizeSymbol(symbol) ?? symbol.toUpperCase();
}
