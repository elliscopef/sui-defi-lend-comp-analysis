import { graphqlQuery } from "../user-index/graphql";
import { fetchWithReplay } from "../http-replay";
import { normalizeCoinType, normalizeSymbol, poolKeyForSymbol, symbolFromCoinType } from "../user-index/symbols";
import {
  currentDebtNative,
  fluidLendingAssetsNative,
  fluidVaultDebtNative,
  scaleByDecimals,
  suilendBorrowedNative,
  requireFiniteNumber,
} from "./scale";
import { coinPricesResponseSchema, validateOrFail } from "../schema";

export interface OnchainPoolLiquidity {
  protocol_id: "suilend" | "fluid" | "current";
  symbol: string;
  coin_type: string | null;
  supplied_native: number | null;
  borrowed_native: number | null;
  available_native: number | null;
  decimals: number | null;
  method: string;
}

const SUILEND_MARKET = "0x84030d26d85eaa7035084a057f2f11f701b7e2e4eda87551becbc7c97505ece1";
const CURRENT_MARKET = "0x41f3d76aee8b20e53f7d0d395fdc09e241e683c7bc5d0f69674b545ee42549df";
const FLUID_LENDING_STATE = "0x11bacb8b84491e096083f871496099d5522dfc115a0314199121e7d9f3ecb5de";
const FLUID_VAULT = "0x1aa798a27078d82ec208910c3aebd2c68f41e4412ebba30c941107b4d372a624";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function decimalValue(value: unknown): string | number | null {
  if (typeof value === "string" || typeof value === "number") return value;
  const rec = asRecord(value);
  if (!rec) return null;
  if (typeof rec.value === "string" || typeof rec.value === "number") return rec.value;
  const nested = asRecord(rec.value);
  if (nested && (typeof nested.value === "string" || typeof nested.value === "number")) {
    return nested.value;
  }
  return null;
}

const coinMetadataCache = new Map<string, Promise<{ symbol: string; decimals: number | null }>>();

async function symbolForCoin(coinType: string, decimalsHint?: number | null): Promise<{
  symbol: string;
  decimals: number | null;
}> {
  const normalized = normalizeCoinType(coinType) ?? coinType;
  const cached = coinMetadataCache.get(normalized);
  if (cached) {
    const meta = await cached;
    return { symbol: meta.symbol, decimals: meta.decimals ?? decimalsHint ?? null };
  }
  const pending = lookupCoinMetadata(normalized, decimalsHint);
  coinMetadataCache.set(normalized, pending);
  return pending;
}

async function lookupCoinMetadata(normalized: string, decimalsHint?: number | null): Promise<{
  symbol: string;
  decimals: number | null;
}> {
  try {
    const payload = await graphqlQuery<{
      data?: { coinMetadata?: { symbol?: string | null; decimals?: number | null } | null };
    }>(`query($coinType: String!) { coinMetadata(coinType: $coinType) { symbol decimals } }`, {
      coinType: normalized,
    });
    const symbol =
      normalizeSymbol(payload.data?.coinMetadata?.symbol) ??
      normalizeSymbol(symbolFromCoinType(normalized)) ??
      symbolFromCoinType(normalized);
    return {
      symbol: poolKeyForSymbol(symbol),
      decimals: payload.data?.coinMetadata?.decimals ?? decimalsHint ?? null,
    };
  } catch {
    const fallback = normalizeSymbol(symbolFromCoinType(normalized)) ?? symbolFromCoinType(normalized);
    return { symbol: poolKeyForSymbol(fallback), decimals: decimalsHint ?? null };
  }
}

async function fetchObjectJson(address: string): Promise<Record<string, unknown> | null> {
  const payload = await graphqlQuery<{
    data?: { object?: { asMoveObject?: { contents?: { json?: Record<string, unknown> } } } | null };
  }>(
    `query($address: String!) { object(address: $address) { asMoveObject { contents { json } } } }`,
    { address },
  );
  return payload.data?.object?.asMoveObject?.contents?.json ?? null;
}

async function fetchSuilendPools(): Promise<OnchainPoolLiquidity[]> {
  const json = await fetchObjectJson(SUILEND_MARKET);
  const reserves = Array.isArray(json?.reserves) ? json.reserves : [];
  const parsed = reserves.map((row) => {
    const rec = asRecord(row);
    if (!rec) return null;
    const coinRaw =
      typeof rec.coin_type === "string"
        ? rec.coin_type
        : typeof asRecord(rec.coin_type)?.name === "string"
          ? String(asRecord(rec.coin_type)?.name)
          : null;
    if (!coinRaw) throw new Error("Suilend reserve is missing coin_type");
    const decimals = requireFiniteNumber(
      typeof rec.mint_decimals === "string" || typeof rec.mint_decimals === "number"
        ? rec.mint_decimals
        : null,
      "Suilend mint_decimals",
    );
    return { rec, coinRaw, decimals };
  });
  await Promise.all(parsed.map((row) => (row ? symbolForCoin(row.coinRaw, row.decimals) : null)));
  const out: OnchainPoolLiquidity[] = [];
  for (const row of parsed) {
    if (!row) continue;
    const { rec, coinRaw, decimals } = row;
    const meta = await symbolForCoin(coinRaw, decimals);
    requireFiniteNumber(rec.available_amount, "Suilend available_amount");
    requireFiniteNumber(decimalValue(rec.borrowed_amount), "Suilend borrowed_amount");
    const available = scaleByDecimals(rec.available_amount as string, meta.decimals);
    const borrowed = suilendBorrowedNative(decimalValue(rec.borrowed_amount), meta.decimals);
    if (available === null || borrowed === null) throw new Error("Suilend reserve amounts are invalid");
    const supplied = available + borrowed;
    out.push({
      protocol_id: "suilend",
      symbol: meta.symbol,
      coin_type: normalizeCoinType(coinRaw),
      supplied_native: supplied,
      borrowed_native: borrowed,
      available_native: available,
      decimals: meta.decimals,
      method:
        "Suilend Main Market reserve: supplied = available_amount + borrowed_amount; borrowed_amount is WAD 1e18 raw units",
    });
  }
  return out;
}

async function fetchCurrentPools(): Promise<OnchainPoolLiquidity[]> {
  const market = await fetchObjectJson(CURRENT_MARKET);
  const reserves = asRecord(market?.reserves);
  const table = asRecord(reserves?.table);
  const inner = asRecord(table?.table);
  const tableId = typeof inner?.id === "string" ? inner.id : typeof table?.id === "string" ? table.id : null;
  if (!tableId) return [];

  const payload = await graphqlQuery<{
    data?: {
      address?: {
        dynamicFields?: {
          pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
          nodes?: Array<{ name?: { json?: unknown }; value?: { json?: Record<string, unknown> } }>;
        };
      };
    };
  }>(
    `query($address: String!, $after: String) {
      address(address: $address) {
        dynamicFields(first: 50, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { name { json } value { ... on MoveValue { json } } }
        }
      }
    }`,
    { address: tableId, after: null },
  );

  const nodes = [...(payload.data?.address?.dynamicFields?.nodes ?? [])];
  let cursor = payload.data?.address?.dynamicFields?.pageInfo?.hasNextPage
    ? payload.data.address.dynamicFields.pageInfo.endCursor
    : null;
  while (cursor) {
    const page = await graphqlQuery<{
      data?: {
        address?: {
          dynamicFields?: {
            pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
            nodes?: Array<{ name?: { json?: unknown }; value?: { json?: Record<string, unknown> } }>;
          };
        };
      };
    }>(
      `query($address: String!, $after: String) {
        address(address: $address) {
          dynamicFields(first: 50, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes { name { json } value { ... on MoveValue { json } } }
          }
        }
      }`,
      { address: tableId, after: cursor },
    );
    nodes.push(...(page.data?.address?.dynamicFields?.nodes ?? []));
    cursor = page.data?.address?.dynamicFields?.pageInfo?.hasNextPage
      ? page.data.address.dynamicFields.pageInfo.endCursor ?? null
      : null;
  }

  await Promise.all(
    nodes.map((node) => {
      const coinType = typeof node.name?.json === "string" ? node.name.json : null;
      return coinType ? symbolForCoin(coinType) : null;
    }),
  );
  const out: OnchainPoolLiquidity[] = [];
  for (const node of nodes) {
    const coinType = typeof node.name?.json === "string" ? node.name.json : null;
    const json = node.value?.json ?? null;
    if (!coinType || !json) throw new Error("Current reserve is malformed");
    const meta = await symbolForCoin(coinType);
    requireFiniteNumber(json.total_supply, "Current total_supply");
    requireFiniteNumber(json.cash, "Current cash");
    requireFiniteNumber(decimalValue(json.debt), "Current debt");
    const supplied = scaleByDecimals(json.total_supply as string, meta.decimals);
    const available = scaleByDecimals(json.cash as string, meta.decimals);
    const borrowed = currentDebtNative(decimalValue(json.debt), meta.decimals);
    if (supplied === null || available === null || borrowed === null) throw new Error("Current reserve amounts are invalid");
    out.push({
      protocol_id: "current",
      symbol: meta.symbol,
      coin_type: normalizeCoinType(coinType),
      supplied_native: supplied,
      borrowed_native: borrowed,
      available_native: available,
      decimals: meta.decimals,
      method:
        "Current MainMarket reserve: total_supply and cash are raw token units; debt is WAD 1e18 raw units",
    });
  }
  return out;
}

async function fetchFluidPools(): Promise<OnchainPoolLiquidity[]> {
  const lending = await fetchObjectJson(FLUID_LENDING_STATE);
  const vault = await fetchObjectJson(FLUID_VAULT);
  const supply = asRecord(lending?.supply)?.value;
  requireFiniteNumber(supply, "Fluid supply");
  requireFiniteNumber(lending?.token_exchange_price, "Fluid token_exchange_price");
  requireFiniteNumber(vault?.total_borrow, "Fluid total_borrow");
  const supplied = fluidLendingAssetsNative(
    supply as string,
    lending?.token_exchange_price as string,
    6,
  );
  const borrowed = fluidVaultDebtNative(vault?.total_borrow as string);
  if (supplied === null || borrowed === null) throw new Error("Fluid reserve amounts are invalid");
  return [
    {
      protocol_id: "fluid",
      symbol: "USDC",
      coin_type: "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC",
      supplied_native: supplied,
      borrowed_native: borrowed,
      available_native:
        supplied !== null && borrowed !== null ? Math.max(supplied - borrowed, 0) : null,
      decimals: 6,
      method:
        "Fluid USDC single-vault sample: supplied = LendingState.supply × token_exchange_price / 1e12; borrowed = one VaultMarket.total_borrow / 1e9",
    },
  ];
}

export async function fetchOnchainPoolLiquidity(): Promise<{
  pools: OnchainPoolLiquidity[];
  errors: string[];
}> {
  const errors: string[] = [];
  const pools: OnchainPoolLiquidity[] = [];
  const tasks: Array<Promise<OnchainPoolLiquidity[]>> = [
    fetchSuilendPools().catch((err: unknown) => {
      errors.push(`Suilend reserves: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }),
    fetchCurrentPools().catch((err: unknown) => {
      errors.push(`Current reserves: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }),
    fetchFluidPools().catch((err: unknown) => {
      errors.push(`Fluid reserves: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }),
  ];
  const groups = await Promise.all(tasks);
  for (const group of groups) pools.push(...group);
  for (const protocol of ["suilend", "current", "fluid"] as const) {
    if (!pools.some((pool) => pool.protocol_id === protocol)) {
      errors.push(`${protocol} reserves empty or malformed`);
    }
  }
  return { pools, errors };
}

export async function fetchCoinPricesUsd(
  coinTypes: string[],
): Promise<Record<string, number>> {
  const unique = [...new Set(coinTypes.filter(Boolean))];
  if (!unique.length) return {};
  const keys = unique.map((c) => `sui:${c.startsWith("0x") ? c : `0x${c}`}`).join(",");
  const url = `https://coins.llama.fi/prices/current/${keys}`;
  const res = await fetchWithReplay(url, {
    headers: { Accept: "application/json", "User-Agent": "NAVI-Intel/1.0 (private executive dashboard)" },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`DefiLlama prices HTTP ${res.status}`);
  const checked = validateOrFail(coinPricesResponseSchema, await res.json(), "coin prices");
  if (!checked.ok) throw new Error(checked.error);
  const raw: Record<string, number | null> = {};
  for (const [key, value] of Object.entries(checked.data.coins ?? {})) {
    const coin = key.replace(/^sui:/, "");
    // Keep every raw alias row, including invalid prices, so validation can reject them.
    raw[coin] = typeof value?.price === "number" ? value.price : value?.price === null ? null : Number.NaN;
  }
  return raw as Record<string, number>;
}

export function indexOnchainPools(
  pools: OnchainPoolLiquidity[],
): Record<string, OnchainPoolLiquidity> {
  const out: Record<string, OnchainPoolLiquidity> = {};
  for (const pool of pools) {
    out[`${pool.protocol_id}:${pool.symbol}`] = pool;
  }
  return out;
}