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

function splitTopLevel(value: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "<") depth += 1;
    if (char === ">") depth -= 1;
    if (char === separator && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

function topLevelMarker(value: string): number {
  let depth = 0;
  for (let index = 0; index < value.length - 1; index += 1) {
    const char = value[index];
    if (char === "<") depth += 1;
    if (char === ">") depth -= 1;
    if (depth === 0 && char === ":" && value[index + 1] === ":") return index;
  }
  return -1;
}

function padAddress(addr: string): string | null {
  const hex = addr.replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length > 64) return null;
  return `0x${hex.toLowerCase().padStart(64, "0")}`;
}

function normalizeTypeParams(name: string): string {
  const start = name.indexOf("<");
  if (start < 0 || !name.endsWith(">")) return name;
  const outer = name.slice(0, start);
  const inner = name.slice(start + 1, -1);
  const parts = splitTopLevel(inner, ",").map((part) => part.trim()).filter(Boolean);
  return `${outer}<${parts.map((part) => normalizeCoinType(part) ?? part).join(", ")}>`;
}

/**
 * Canonical coin type. Only the address is normalized: padded to 64 hex and lowercased.
 * Move module and type identifiers stay case-sensitive. Generics and primitives get no 0x prefix.
 */
const normalizedCoinTypes = new Map<string, string | null>();

export function normalizeCoinType(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cached = normalizedCoinTypes.get(raw);
  if (cached !== undefined) return cached;
  const normalized = normalizeCoinTypeUncached(raw);
  if (normalizedCoinTypes.size > 4096) normalizedCoinTypes.clear();
  normalizedCoinTypes.set(raw, normalized);
  return normalized;
}

function normalizeCoinTypeUncached(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const marker = topLevelMarker(value);
  if (marker < 0) {
    if (value.includes("<")) return normalizeTypeParams(value);
    return value;
  }
  const addr = padAddress(value.slice(0, marker));
  if (!addr) return value;
  const rest = value.slice(marker + 2);
  const moduleEnd = rest.indexOf("::");
  if (moduleEnd < 0) return value;
  const moduleName = rest.slice(0, moduleEnd);
  const name = rest.slice(moduleEnd + 2);
  if (!moduleName || !name || moduleName.includes("::")) return value;
  return `${addr}::${moduleName}::${normalizeTypeParams(name)}`;
}

const priceIndexes = new WeakMap<object, Map<string, number>>();

function priceIndex(prices: Record<string, unknown>): Map<string, number> {
  const cached = priceIndexes.get(prices);
  if (cached) return cached;
  const index = new Map<string, number>();
  for (const [key, value] of Object.entries(prices)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
    const canonical = normalizeCoinType(key);
    if (canonical && !index.has(canonical)) index.set(canonical, value);
  }
  priceIndexes.set(prices, index);
  return index;
}

export function priceForCoin(prices: Record<string, unknown> | null | undefined, coinType: string | null | undefined): number | null {
  if (!prices || !coinType) return null;
  const canonical = normalizeCoinType(coinType);
  if (!canonical) return null;
  return priceIndex(prices).get(canonical) ?? null;
}

export function symbolFromCoinType(coinType: string): string {
  const parts = coinType.split("::");
  const name = parts[parts.length - 1] ?? coinType;
  return name.replace(/<.*>$/, "").toUpperCase();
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
