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

function splitOuterCoinType(value: string): { addr: string; module: string; name: string } | null {
  const first = value.indexOf("::");
  if (first < 0) return null;
  const second = value.indexOf("::", first + 2);
  if (second < 0) return null;
  const addr = value.slice(0, first);
  const moduleName = value.slice(first + 2, second);
  const name = value.slice(second + 2);
  if (!addr || !moduleName || !name) return null;
  return { addr, module: moduleName, name };
}

function normalizeTypeParams(name: string): string {
  const start = name.indexOf("<");
  if (start < 0 || !name.endsWith(">")) return name;
  const outer = name.slice(0, start);
  const inner = name.slice(start + 1, -1);
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of inner) {
    if (char === "<") depth += 1;
    if (char === ">") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  const normalized = parts.map((part) => normalizeCoinType(part) ?? part);
  return `${outer}<${normalized.join(", ")}>`;
}

/** Canonical coin type. Only the outer address::module::name is split; generic parameters stay intact. */
export function normalizeCoinType(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  if (value.startsWith("0x") || value.startsWith("0X")) value = value.slice(2);
  const parts = splitOuterCoinType(value);
  if (!parts) return value.toLowerCase();
  const addr = parts.addr.replace(/^0+/, "") || "0";
  const name = parts.name;
  const genericAt = name.indexOf("<");
  const normalizedName = genericAt < 0 ? name.toLowerCase() : `${name.slice(0, genericAt).toLowerCase()}${normalizeTypeParams(name).slice(genericAt)}`;
  return `0x${addr.toLowerCase()}::${parts.module.toLowerCase()}::${normalizedName}`;
}

export function priceForCoin(prices: Record<string, unknown> | null | undefined, coinType: string | null | undefined): number | null {
  if (!prices || !coinType) return null;
  const canonical = normalizeCoinType(coinType);
  if (!canonical) return null;
  for (const [key, value] of Object.entries(prices)) {
    if (normalizeCoinType(key) !== canonical) continue;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return null;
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
