import { graphqlQuery } from "../user-index/graphql";
import { fetchWithReplay } from "../http-replay";
import { normalizeCoinType, normalizeSymbol, poolKeyForSymbol } from "../user-index/symbols";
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

const METADATA_TIMEOUT_MS = 8_000;
const METADATA_ATTEMPTS = 1;
// serviceConfig reports maxRichQueries 21. On 2027-01-02 the public endpoint returned every
// Suilend alias only at batch size 8; size 11 left 13 aliases empty and needed single retries.
const METADATA_PAYLOAD_LIMIT = 5_000;
const METADATA_NODE_LIMIT = 300;
const METADATA_RICH_QUERY_LIMIT = 8;

export interface CoinMetadata {
  symbol: string;
  decimals: number;
}

function metadataAlias(index: number, coinType: string): string {
  return `c${index}: coinMetadata(coinType: ${JSON.stringify(coinType)}) { symbol decimals }`;
}

function metadataChunks(coinTypes: string[]): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  const fits = (coins: string[]) => {
    const query = `query { ${coins.map((coin, index) => metadataAlias(index, coin)).join(" ")} }`;
    const nodes = 1 + coins.length * 3;
    return coins.length <= METADATA_RICH_QUERY_LIMIT && query.length <= METADATA_PAYLOAD_LIMIT && nodes <= METADATA_NODE_LIMIT;
  };
  for (const coin of coinTypes) {
    const next = [...current, coin];
    if (current.length > 0 && !fits(next)) {
      chunks.push(current);
      current = [coin];
    } else {
      current = next;
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

async function fetchMetadataChunk(coinTypes: string[]): Promise<Map<string, CoinMetadata>> {
  const query = `query { ${coinTypes.map((coin, index) => metadataAlias(index, coin)).join(" ")} }`;
  const payload = await graphqlQuery<{ data?: Record<string, { symbol?: string | null; decimals?: number | null } | null> }>(
    query,
    undefined,
    { attempts: METADATA_ATTEMPTS, timeoutMs: METADATA_TIMEOUT_MS, allowErrors: true },
  );
  const out = new Map<string, CoinMetadata>();
  coinTypes.forEach((coin, index) => {
    const row = payload.data?.[`c${index}`];
    const symbol = normalizeSymbol(row?.symbol);
    const decimals = row?.decimals;
    if (!symbol || typeof decimals !== "number" || !Number.isFinite(decimals)) return;
    out.set(coin, { symbol: poolKeyForSymbol(symbol), decimals });
  });
  return out;
}

/** One refresh fetches each unique coin once. Nothing is retained for the next refresh. */
export async function fetchCoinMetadata(coinTypes: string[]): Promise<Map<string, CoinMetadata>> {
  const unique = [...new Set(coinTypes.map((coin) => normalizeCoinType(coin) ?? coin).filter(Boolean))];
  const out = new Map<string, CoinMetadata>();
  if (unique.length === 0) return out;
  const { replayEnabled } = await import("../http-replay");
  if (replayEnabled()) {
    for (const coin of unique) {
      const payload = await graphqlQuery<{
        data?: { coinMetadata?: { symbol?: string | null; decimals?: number | null } | null };
      }>(`query($coinType: String!) { coinMetadata(coinType: $coinType) { symbol decimals } }`, { coinType: coin }, {
        attempts: METADATA_ATTEMPTS,
        timeoutMs: METADATA_TIMEOUT_MS,
      });
      const symbol = normalizeSymbol(payload.data?.coinMetadata?.symbol);
      const decimals = payload.data?.coinMetadata?.decimals;
      if (!symbol || typeof decimals !== "number" || !Number.isFinite(decimals)) {
        throw new Error(`coin metadata missing for ${coin}`);
      }
      out.set(coin, { symbol: poolKeyForSymbol(symbol), decimals });
    }
    return out;
  }
  const chunks = metadataChunks(unique);
  for (let i = 0; i < chunks.length; i += 2) {
    const wave = await Promise.all(chunks.slice(i, i + 2).map((chunk) => fetchMetadataChunk(chunk)));
    for (const rows of wave) {
      for (const [coin, meta] of rows) out.set(coin, meta);
    }
  }
  const missing = unique.filter((coin) => !out.has(coin));
  for (let i = 0; i < missing.length; i += 2) {
    const wave = await Promise.all(missing.slice(i, i + 2).map((coin) => fetchMetadataChunk([coin])));
    for (const rows of wave) {
      for (const [found, meta] of rows) out.set(found, meta);
    }
  }
  for (const coin of unique) {
    if (!out.has(coin)) throw new Error(`coin metadata missing for ${coin}`);
  }
  return out;
}

function requireMetadata(table: Map<string, CoinMetadata>, coinType: string): CoinMetadata {
  const normalized = normalizeCoinType(coinType) ?? coinType;
  const meta = table.get(normalized);
  if (!meta) throw new Error(`coin metadata missing for ${normalized}`);
  return meta;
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

function buildSuilendPools(json: Record<string, unknown> | null, metadata: Map<string, CoinMetadata>): OnchainPoolLiquidity[] {
  const reserves = Array.isArray(json?.reserves) ? json.reserves : [];
  const out: OnchainPoolLiquidity[] = [];
  for (const row of reserves) {
    const rec = asRecord(row);
    if (!rec) continue;
    const coinRaw =
      typeof rec.coin_type === "string"
        ? rec.coin_type
        : typeof asRecord(rec.coin_type)?.name === "string"
          ? String(asRecord(rec.coin_type)?.name)
          : null;
    if (!coinRaw) throw new Error("Suilend reserve is missing coin_type");
    requireFiniteNumber(
      typeof rec.mint_decimals === "string" || typeof rec.mint_decimals === "number"
        ? rec.mint_decimals
        : null,
      "Suilend mint_decimals",
    );
    const meta = requireMetadata(metadata, coinRaw);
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

type CurrentReserveNode = { name?: { json?: unknown }; value?: { json?: Record<string, unknown> } };

async function loadCurrentReserveNodes(): Promise<CurrentReserveNode[]> {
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
  return nodes;
}

function buildCurrentPools(nodes: CurrentReserveNode[], metadata: Map<string, CoinMetadata>): OnchainPoolLiquidity[] {
  const out: OnchainPoolLiquidity[] = [];
  for (const node of nodes) {
    const coinType = typeof node.name?.json === "string" ? node.name.json : null;
    const json = node.value?.json ?? null;
    if (!coinType || !json) throw new Error("Current reserve is malformed");
    const meta = requireMetadata(metadata, coinType);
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
  let metadata = new Map<string, CoinMetadata>();
  let suilendJson: Record<string, unknown> | null = null;
  let currentNodes: CurrentReserveNode[] = [];
  try {
    [suilendJson, currentNodes] = await Promise.all([fetchObjectJson(SUILEND_MARKET), loadCurrentReserveNodes()]);
    const coins: string[] = [];
    for (const row of Array.isArray(suilendJson?.reserves) ? suilendJson.reserves : []) {
      const rec = asRecord(row);
      const coinRaw =
        typeof rec?.coin_type === "string"
          ? rec.coin_type
          : typeof asRecord(rec?.coin_type)?.name === "string"
            ? String(asRecord(rec?.coin_type)?.name)
            : null;
      if (coinRaw) coins.push(coinRaw);
    }
    for (const node of currentNodes) {
      if (typeof node.name?.json === "string") coins.push(node.name.json);
    }
    metadata = await fetchCoinMetadata(coins);
  } catch (err) {
    errors.push(`Coin metadata: ${err instanceof Error ? err.message : String(err)}`);
  }
  const groups = await Promise.all([
    Promise.resolve()
      .then(() => buildSuilendPools(suilendJson, metadata))
      .catch((err: unknown) => {
        errors.push(`Suilend reserves: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      }),
    Promise.resolve()
      .then(() => buildCurrentPools(currentNodes, metadata))
      .catch((err: unknown) => {
        errors.push(`Current reserves: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      }),
    fetchFluidPools().catch((err: unknown) => {
      errors.push(`Fluid reserves: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }),
  ]);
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