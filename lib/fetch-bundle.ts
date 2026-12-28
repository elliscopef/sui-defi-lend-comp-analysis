import {
  ENDPOINTS,
  GQL_NAVI_POOLS,
  GQL_PROTOCOL_USERS,
  PROTOCOL_FETCH_SLUGS,
  TIMEOUTS,
} from "./endpoints";
import { fetchJson, postJson, type FetchResult } from "./http";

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
  token?: { symbol?: string; decimals?: number };
  oracle?: { price?: string };
  supplyIncentiveApyInfo?: {
    vaultApr?: string;
    boostedApr?: string;
    stakingYieldApy?: string;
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
  }
}

export async function fetchAllSources(): Promise<FetchBundle> {
  const startedAt = Date.now();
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
    ...protocolEntries,
  ]);

  const protocols: Record<string, FetchResult<LlamaProtocol>> = {};
  for (const entry of protocolResults) {
    const [slug, result] = entry as readonly [string, FetchResult<LlamaProtocol>];
    protocols[slug] = result;
  }

  return {
    startedAt,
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
    protocols,
    fees,
    revenue,
    yields,
    merklOpportunities,
    merklCampaigns,
    naviPools,
    naviStats,
    graphqlUsers,
    graphqlPools,
  };
}
