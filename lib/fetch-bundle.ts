import {
  ENDPOINTS,
  GQL_NAVI_POOLS,
  GQL_PROTOCOL_USERS,
  PROTOCOL_FETCH_SLUGS,
  TIMEOUTS,
} from "./endpoints";
import { fetchJson, postJson, type FetchResult } from "./http";
import {
  fetchCoinPricesUsd,
  fetchOnchainPoolLiquidity,
} from "./adapters/onchain-pools";
import { beginRefreshProgress, finishRefreshProgress, tickRefreshProgress } from "./refresh-progress";
import { priceForCoin } from "./user-index/symbols";
import { parseWormholeDecimal } from "./finite";
import { REQUIRED_YIELD_POOL_IDS } from "./required-members";
import {
  bridgeAggregatorsSchema,
  dexsSchema,
  feesSchema,
  graphqlResponseSchema,
  coinPricesSchema,
  historicalChainTvlSchema,
  llamaProtocolSchema,
  merklCampaignsSchema,
  merklOpportunitiesSchema,
  naviPoolsSchema,
  naviStatsSchema,
  revenueSchema,
  stablecoinsSchema,
  suiPctSchema,
  suiPriceSchema,
  validateOrFail,
  voloVaultsSchema,
  wormholeSchema,
} from "./schema";

export interface LlamaProtocol {
  name?: string;
  currentChainTvls?: Record<string, number>;
  chainTvls?: Record<
    string,
    { tvl?: Array<{ date: number; totalLiquidityUSD: number }> }
  >;
  tvl?: Array<{ date: number; totalLiquidityUSD: number }>;
}

export interface LlamaOverview {
  protocols?: Array<{
    name?: string;
    slug?: string;
    total24h?: number;
    total7d?: number;
    total30d?: number;
  }>;
}

export interface YieldPool {
  pool: string;
  project: string;
  symbol: string;
  poolMeta: string | null;
  tvlUsd: number | null;
  apyBase: number | null;
  apyReward: number | null;
  apy: number | null;
  chain: string;
  underlyingTokens?: string[] | null;
}

export interface MerklOpportunity {
  id: string;
  name: string;
  apr: number;
  tvl: number;
  dailyRewards: number;
  protocol?: { id?: string; name?: string };
  rewardsRecord?: {
    breakdowns?: Array<{
      amount?: string;
      value?: number;
      token?: { decimals?: number; symbol?: string; price?: number };
    }>;
  };
}

export interface MerklCampaign {
  campaignId: string;
  type: string;
  startTimestamp: number;
  endTimestamp: number;
  amount: string;
  opportunityId: string;
  dailyRewards?: number;
  apr?: number;
  rewardToken?: { decimals?: number; symbol?: string; price?: number };
  params?: {
    symbolTargetToken?: string;
    symbolUnderlyingToken?: string;
    decimalsRewardToken?: number;
    distributionMethodParameters?: {
      distributionSettings?: { side?: string };
    };
  };
}

export interface NaviPool {
  id: number;
  totalSupplyAmount: string;
  borrowedAmount: string;
  token?: { symbol?: string; decimals?: number; coinType?: string; price?: number };
  oracle?: { price?: string };
  supplyIncentiveApyInfo?: {
    vaultApr?: string;
    boostedApr?: string;
    stakingYieldApy?: string;
    underlyingApy?: string;
    apy?: string;
  };
  borrowIncentiveApyInfo?: {
    vaultApr?: string;
    boostedApr?: string;
    apy?: string;
  };
}

export interface NaviStats {
  tvl?: number;
  totalBorrowUsd?: number;
  userAmount?: number;
  interactionUserAmount?: number;
}

export interface GraphqlUsers {
  data?: {
    naviStorage?: {
      asMoveObject?: {
        contents?: { json?: { user_info?: { size?: string | number } } };
      };
    };
    suilendMarket?: {
      asMoveObject?: {
        contents?: { json?: { obligations?: { size?: string | number } } };
      };
    };
  };
}

export interface GraphqlNaviPools {
  data?: {
    address?: {
      dynamicFields?: {
        nodes?: Array<{
          value?: {
            json?: {
              id?: number;
              supply_balance?: { user_state?: { size?: string | number } };
              borrow_balance?: { user_state?: { size?: string | number } };
            };
          };
        }>;
      };
    };
  };
}

export interface FetchBundle {
  startedAt: number;
  chains: FetchResult<Array<{ name: string; tvl: number }>>;
  historicalChainTvl: FetchResult<Array<{ date: number; tvl: number }>>;
  stablecoins: FetchResult<
    Array<{
      date: string | number;
      totalCirculatingUSD?: { peggedUSD?: number };
      totalBridgedToUSD?: { peggedUSD?: number };
    }>
  >;
  dexs: FetchResult<{ total24h?: number; total7d?: number; change_7d?: number }>;
  suiPrice: FetchResult<{
    coins: Record<string, { price: number; timestamp: number }>;
  }>;
  suiPct1d: FetchResult<{ coins: Record<string, number> }>;
  suiPct7d: FetchResult<{ coins: Record<string, number> }>;
  wormhole7d: FetchResult<{
    txs?: Array<{
      chain?: number;
      volume?: string | number;
      destinations?: Array<{ chain?: number; volume?: string | number }>;
    }>;
  }>;
  wormhole30d: FetchResult<{
    txs?: Array<{
      chain?: number;
      volume?: string | number;
      destinations?: Array<{ chain?: number; volume?: string | number }>;
    }>;
  }>;
  bridgeAggregators: FetchResult<{
    total7d?: number;
    total30d?: number;
    total24h?: number;
  }>;
  protocols: Record<string, FetchResult<LlamaProtocol>>;
  fees: FetchResult<LlamaOverview>;
  revenue: FetchResult<LlamaOverview>;
  yields: FetchResult<{ data: YieldPool[] }>;
  merklOpportunities: FetchResult<MerklOpportunity[]>;
  merklCampaigns: FetchResult<MerklCampaign[]>;
  naviPools: FetchResult<{ data: NaviPool[] }>;
  naviStats: FetchResult<{ data: NaviStats }>;
  graphqlUsers: FetchResult<GraphqlUsers>;
  graphqlPools: FetchResult<GraphqlNaviPools>;
  onchainPools: FetchResult<{
    pools: import("./adapters/onchain-pools").OnchainPoolLiquidity[];
    errors: string[];
  }>;
  coinPrices: FetchResult<Record<string, number>>;
  voloVaults: FetchResult<{ data: Array<{ totalStakedUsd?: number | null }> }>;
}

export function validateSuiRows<T extends { name?: string; tvl?: number }>(
  result: FetchResult<T[]>,
  label: string,
  isSui: (row: T) => boolean,
  valid: (row: T) => boolean,
): FetchResult<T[]> {
  if (!result.ok) return result;
  if (!Array.isArray(result.data)) {
    return { ok: false, error: `${label} malformed: expected an array`, latencyMs: result.latencyMs, status: result.status };
  }
  const kept: T[] = [];
  let filteredCount = 0;
  let malformedCount = 0;
  const droppedRequired: string[] = [];
  for (const row of result.data) {
    if (!row || typeof row !== "object" || !valid(row)) {
      malformedCount += 1;
      if (row && typeof row === "object" && isSui(row)) droppedRequired.push(`${label}:Sui`);
      continue;
    }
    if (!isSui(row)) {
      filteredCount += 1;
      continue;
    }
    kept.push(row);
  }
  if (malformedCount) {
    return { ok: false, error: `${label} malformed: ${malformedCount} malformed rows`, latencyMs: result.latencyMs, status: result.status };
  }
  return { ok: true, data: kept, latencyMs: result.latencyMs, status: result.status, droppedCount: filteredCount, filteredCount, malformedCount, droppedRequired };
}

export function validateYieldRows(
  result: FetchResult<{ data: YieldPool[] }>,
): FetchResult<{ data: YieldPool[] }> {
  if (!result.ok) return result;
  const rows = result.data?.data;
  if (!Array.isArray(rows)) {
    return { ok: false, error: "yields malformed: expected data array", latencyMs: result.latencyMs, status: result.status };
  }
  const kept: YieldPool[] = [];
  const prefiltered = (result.data as { filteredCount?: unknown }).filteredCount;
  let filteredCount = typeof prefiltered === "number" && Number.isFinite(prefiltered) ? prefiltered : 0;
  let malformedCount = 0;
  const droppedRequired: string[] = [];
  const requiredPools = new Set<string>(REQUIRED_YIELD_POOL_IDS);
  for (const row of rows) {
    const identified = row && typeof row.pool === "string" && row.pool && typeof row.project === "string" && row.project;
    const chain = row && typeof row.chain === "string" ? row.chain : "";
    if (!identified || !chain) {
      malformedCount += 1;
      if (row && typeof row.pool === "string" && requiredPools.has(row.pool)) droppedRequired.push(`yields:${row.pool}`);
      continue;
    }
    if (chain !== "Sui") {
      filteredCount += 1;
      if (requiredPools.has(row.pool)) droppedRequired.push(`yields:${row.pool}`);
      continue;
    }
    if (typeof row.symbol !== "string") {
      malformedCount += 1;
      continue;
    }
    kept.push(row);
  }
  if (malformedCount || droppedRequired.length) {
    return { ok: false, error: `yields malformed: ${malformedCount} malformed rows`, latencyMs: result.latencyMs, status: result.status };
  }
  return { ok: true, data: { data: kept }, latencyMs: result.latencyMs, status: result.status, droppedCount: filteredCount, filteredCount, malformedCount, droppedRequired };
}

export function coerceWormholeVolumes<T>(result: FetchResult<T>, label: string): FetchResult<T> {
  if (!result.ok) return result;
  const data = result.data as { txs?: Array<{ volume?: unknown; destinations?: Array<{ volume?: unknown }> }> };
  if (!Array.isArray(data?.txs)) return result;
  for (const tx of data.txs) {
    const volume = parseWormholeDecimal(tx.volume);
    if (volume === null) {
      return { ok: false, error: `${label} volume is not a documented decimal`, latencyMs: result.latencyMs, status: result.status };
    }
    tx.volume = volume;
    for (const dest of tx.destinations ?? []) {
      const destVolume = parseWormholeDecimal(dest.volume);
      if (destVolume === null) {
        return { ok: false, error: `${label} destination volume is not a documented decimal`, latencyMs: result.latencyMs, status: result.status };
      }
      dest.volume = destVolume;
    }
  }
  return result;
}

export function countOverviewDrops<T extends { protocols?: Array<{ slug?: unknown }> }>(
  result: FetchResult<T>,
  label: string,
  requiredSlugs: readonly string[],
): FetchResult<T> {
  if (!result.ok) return result;
  const rows = result.data?.protocols;
  if (!Array.isArray(rows)) return result;
  const kept = [];
  let malformedCount = 0;
  const droppedRequired: string[] = [];
  for (const row of rows) {
    if (!row || typeof row.slug !== "string" || !row.slug) {
      malformedCount += 1;
      continue;
    }
    kept.push(row);
  }
  const present = new Set(kept.map((row) => String(row.slug)));
  for (const slug of requiredSlugs) {
    if (!present.has(slug) && rows.some((row) => row && (row as { slug?: unknown }).slug === slug)) {
      droppedRequired.push(`${label}:${slug}`);
    }
  }
  if (malformedCount || droppedRequired.length) {
    return { ok: false, error: `${label} malformed: ${malformedCount} rows with no slug`, latencyMs: result.latencyMs, status: result.status };
  }
  return {
    ok: true,
    data: { ...result.data, protocols: kept },
    latencyMs: result.latencyMs,
    status: result.status,
    droppedCount: 0,
    filteredCount: 0,
    malformedCount,
    droppedRequired,
  };
}

export function validateResult<T>(
  result: FetchResult<T>,
  schema: Parameters<typeof validateOrFail>[0],
  label: string,
): FetchResult<T> {
  if (!result.ok) return result;
  try {
    const checked = validateOrFail(schema, result.data, label);
    if (!checked.ok) {
      return { ok: false, error: checked.error, latencyMs: result.latencyMs, status: result.status };
    }
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `${label} parse threw: ${message}`, latencyMs: result.latencyMs, status: result.status };
  }
}

function guardParse<T>(label: string, result: FetchResult<T>, parse: (value: FetchResult<T>) => FetchResult<T>): FetchResult<T> {
  try {
    return parse(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `${label} parse threw: ${message}`, latencyMs: result.ok ? result.latencyMs : result.latencyMs, status: result.status };
  }
}

async function wrap<T>(p: Promise<FetchResult<T>>): Promise<FetchResult<T>> {
  try {
    return await p;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: 0,
      status: null,
    };
  } finally {
    tickRefreshProgress();
  }
}

export async function fetchAllSources(): Promise<FetchBundle> {
  const startedAt = Date.now();
  beginRefreshProgress(PROTOCOL_FETCH_SLUGS.length + 22);
  const protocolEntries = PROTOCOL_FETCH_SLUGS.map(
    async (slug) =>
      [slug, await wrap(fetchJson<LlamaProtocol>(ENDPOINTS.protocol(slug), TIMEOUTS.protocol))] as const,
  );

  const [
    chains,
    historicalChainTvl,
    stablecoins,
    dexs,
    suiPrice,
    suiPct1d,
    suiPct7d,
    wormhole7d,
    wormhole30d,
    bridgeAggregators,
    fees,
    revenue,
    yields,
    merklOpportunities,
    merklCampaigns,
    naviPools,
    naviStats,
    graphqlUsers,
    graphqlPools,
    onchainPools,
    voloVaults,
    ...protocolResults
  ] = await Promise.all([
    wrap(fetchJson<FetchBundle["chains"] extends FetchResult<infer T> ? T : never>(ENDPOINTS.chains, TIMEOUTS.chains)),
    wrap(
      fetchJson<FetchBundle["historicalChainTvl"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.historicalChainTvl,
        TIMEOUTS.historicalChainTvl,
      ),
    ),
    wrap(
      fetchJson<FetchBundle["stablecoins"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.stablecoincharts,
        TIMEOUTS.stablecoincharts,
      ),
    ),
    wrap(fetchJson<FetchBundle["dexs"] extends FetchResult<infer T> ? T : never>(ENDPOINTS.dexs, TIMEOUTS.dexs)),
    wrap(
      fetchJson<FetchBundle["suiPrice"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.suiPrice,
        TIMEOUTS.suiPrice,
      ),
    ),
    wrap(
      fetchJson<FetchBundle["suiPct1d"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.suiPct1d,
        TIMEOUTS.suiPct,
      ),
    ),
    wrap(
      fetchJson<FetchBundle["suiPct7d"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.suiPct7d,
        TIMEOUTS.suiPct,
      ),
    ),
    wrap(
      fetchJson<FetchBundle["wormhole7d"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.wormhole7d,
        TIMEOUTS.wormhole,
      ),
    ),
    wrap(
      fetchJson<FetchBundle["wormhole30d"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.wormhole30d,
        TIMEOUTS.wormhole,
      ),
    ),
    wrap(
      fetchJson<FetchBundle["bridgeAggregators"] extends FetchResult<infer T> ? T : never>(
        ENDPOINTS.bridgeAggregators,
        TIMEOUTS.bridgeAggregators,
      ),
    ),
    wrap(fetchJson<LlamaOverview>(ENDPOINTS.fees, TIMEOUTS.fees)),
    wrap(fetchJson<LlamaOverview>(ENDPOINTS.revenue, TIMEOUTS.fees)),
    wrap(fetchJson<{ data: YieldPool[] }>(ENDPOINTS.yields, TIMEOUTS.yields)),
    wrap(fetchJson<MerklOpportunity[]>(ENDPOINTS.merklOpportunities, TIMEOUTS.merkl)),
    wrap(fetchJson<MerklCampaign[]>(ENDPOINTS.merklCampaigns, TIMEOUTS.merkl)),
    wrap(fetchJson<{ data: NaviPool[] }>(ENDPOINTS.naviPools, TIMEOUTS.navi)),
    wrap(fetchJson<{ data: NaviStats }>(ENDPOINTS.naviStats, TIMEOUTS.navi)),
    wrap(postJson<GraphqlUsers>(ENDPOINTS.suiGraphql, { query: GQL_PROTOCOL_USERS }, TIMEOUTS.graphql)),
    wrap(postJson<GraphqlNaviPools>(ENDPOINTS.suiGraphql, { query: GQL_NAVI_POOLS }, TIMEOUTS.graphql)),
    wrap(
      (async () => {
        const started = Date.now();
        const data = await fetchOnchainPoolLiquidity();
        const missingProtocol = (["suilend", "current", "fluid"] as const).find(
          (protocol) => !data.pools.some((pool) => pool.protocol_id === protocol),
        );
        if (!data.pools.length || missingProtocol) {
          return {
            ok: false as const,
            error: data.errors.join("; ") || (missingProtocol ? `${missingProtocol} reserves empty or malformed` : "All on-chain reserve reads failed"),
            latencyMs: Date.now() - started,
            status: 200,
          };
        }
        return {
          ok: true as const,
          data,
          latencyMs: Date.now() - started,
          status: 200,
        };
      })(),
    ),
    wrap(fetchJson<{ data: Array<{ totalStakedUsd?: number | null }> }>(ENDPOINTS.voloVaults, TIMEOUTS.navi)),
    ...protocolEntries,
  ]);

  const protocols: Record<string, FetchResult<LlamaProtocol>> = {};
  for (const entry of protocolResults) {
    const [slug, result] = entry as readonly [string, FetchResult<LlamaProtocol>];
    protocols[slug] = validateResult(result, llamaProtocolSchema, slug);
  }

  const bundle: FetchBundle = {
    startedAt,
    chains: guardParse("chains", chains, (value) => validateSuiRows(value, "chains", (row) => row.name === "Sui", (row) => typeof row.name === "string" && typeof row.tvl === "number")),
    historicalChainTvl: validateResult(historicalChainTvl, historicalChainTvlSchema, "historicalChainTvl"),
    stablecoins: validateResult(stablecoins, stablecoinsSchema, "stablecoins"),
    dexs: validateResult(dexs, dexsSchema, "dexs"),
    suiPrice: validateResult(suiPrice, suiPriceSchema, "sui price"),
    suiPct1d: validateResult(suiPct1d, suiPctSchema, "sui 24h change"),
    suiPct7d: validateResult(suiPct7d, suiPctSchema, "sui 7d change"),
    wormhole7d: guardParse("wormhole 7d", wormhole7d, (value) => coerceWormholeVolumes(validateResult(value, wormholeSchema, "wormhole 7d"), "wormhole 7d")),
    wormhole30d: guardParse("wormhole 30d", wormhole30d, (value) => coerceWormholeVolumes(validateResult(value, wormholeSchema, "wormhole 30d"), "wormhole 30d")),
    bridgeAggregators: validateResult(bridgeAggregators, bridgeAggregatorsSchema, "bridge aggregators"),
    protocols,
    fees: guardParse("fees", fees, (value) => countOverviewDrops(validateResult(value, feesSchema, "fees"), "fees", ["navi-lending", "suilend", "fluid-lending", "current-lending"])),
    revenue: guardParse("revenue", revenue, (value) => countOverviewDrops(validateResult(value, revenueSchema, "revenue"), "revenue", ["navi-lending", "suilend", "fluid-lending", "current-lending"])),
    yields: guardParse("yields", yields, (value) => validateYieldRows(value)),
    merklOpportunities: validateResult(merklOpportunities, merklOpportunitiesSchema, "merkl opportunities"),
    merklCampaigns: validateResult(merklCampaigns, merklCampaignsSchema, "merkl campaigns"),
    naviPools: validateResult(naviPools, naviPoolsSchema, "navi pools"),
    naviStats: validateResult(naviStats, naviStatsSchema, "navi stats"),
    graphqlUsers: validateResult(graphqlUsers, graphqlResponseSchema, "graphql users"),
    graphqlPools: validateResult(graphqlPools, graphqlResponseSchema, "graphql pools"),
    onchainPools,
    voloVaults: validateResult(voloVaults, voloVaultsSchema, "volo vaults"),
    coinPrices: await wrap(
      (async () => {
        const types = onchainPools.ok
          ? onchainPools.data.pools.map((p) => p.coin_type).filter((v): v is string => Boolean(v))
          : [];
        const naviChecked = validateResult(naviPools, naviPoolsSchema, "navi pools");
        if (naviChecked.ok) {
          for (const pool of naviChecked.data.data) {
            const coinType = (pool as { token?: { coinType?: string } }).token?.coinType;
            if (coinType) types.push(coinType);
          }
        }
        const requested = [...new Set(types.filter(Boolean))];
        if (!requested.length) {
          return {
            ok: false as const,
            error: "Coin price lookup skipped because no coin types were available",
            latencyMs: 0,
            status: 200,
          };
        }
        const prices = await fetchCoinPricesUsd(requested);
        const checked = validateOrFail(coinPricesSchema, prices, "coin prices");
        if (!checked.ok) {
          return {
            ok: false as const,
            error: checked.error,
            latencyMs: 0,
            status: 200,
          };
        }
        const priced = requested.filter((coin) => priceForCoin(prices, coin) !== null);
        if (!priced.length) {
          return {
            ok: false as const,
            error: "Coin price lookup returned no prices",
            latencyMs: 0,
            status: 200,
          };
        }
        return {
          ok: true as const,
          data: prices,
          latencyMs: 0,
          status: 200,
        };
      })(),
    ),
  };
  finishRefreshProgress();
  return bundle;
}
