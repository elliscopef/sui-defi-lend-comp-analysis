import { REQUIRED_NAVI_POOL_IDS } from "../lib/decision-sources";
import { REQUIRED_ONCHAIN_POOL_IDS, REQUIRED_YIELD_POOL_IDS } from "../lib/required-members";
import type { FetchBundle } from "../lib/fetch-bundle";

/** Add the required competitor pool ids to a synthetic healthy bundle without replacing its test pools. */
export function withRequiredCompetitorPools(bundle: FetchBundle): FetchBundle {
  if (bundle.yields.ok) {
    const have = new Set(bundle.yields.data.data.map((row) => row.pool));
    const extra = REQUIRED_YIELD_POOL_IDS.filter((pool) => !have.has(pool)).map((pool) => ({
      pool,
      project: "suilend",
      symbol: "STUB",
      chain: "Sui",
      poolMeta: null,
      tvlUsd: 1,
      apyBase: 1,
      apyReward: 0,
      apy: 1,
      underlyingTokens: ["0x2::sui::SUI"],
    }));
    bundle.yields = { ...bundle.yields, data: { data: [...bundle.yields.data.data, ...extra] } };
  }
  if (bundle.onchainPools.ok) {
    const have = new Set(bundle.onchainPools.data.pools.map((pool) => `${pool.protocol_id}:${pool.symbol}`));
    const extra = REQUIRED_ONCHAIN_POOL_IDS.filter((id) => !have.has(id)).map((id) => {
      const [protocol_id, symbol] = id.split(":") as ["suilend" | "current" | "fluid", string];
      return {
        protocol_id,
        symbol,
        coin_type: "0x2::sui::SUI",
        supplied_native: 1,
        borrowed_native: 0,
        available_native: 1,
        decimals: 9,
        method: "required stub",
      };
    });
    bundle.onchainPools = {
      ...bundle.onchainPools,
      data: { ...bundle.onchainPools.data, pools: [...bundle.onchainPools.data.pools, ...extra] },
    };
  }
  if (bundle.naviPools.ok) {
    const have = new Set(bundle.naviPools.data.data.map((row) => String(row.id)));
    const extra = REQUIRED_NAVI_POOL_IDS.filter((id) => !have.has(id)).map((id) => ({
      id: Number(id),
      totalSupplyAmount: "1000000000",
      borrowedAmount: "0",
      token: { symbol: `STUB${id}`, decimals: 9, coinType: "0x2::sui::SUI", price: 1 },
      oracle: { price: "1" },
    }));
    bundle.naviPools = { ...bundle.naviPools, data: { data: [...bundle.naviPools.data.data, ...extra] } };
  }
  if (bundle.naviStats.ok) {
    const data = bundle.naviStats.data.data ?? {};
    bundle.naviStats = {
      ...bundle.naviStats,
      data: { ...bundle.naviStats.data, data: { tvl: 1, userAmount: 1, averageUtilization: 0.4, interactionUserAmount: 1, ...data } as typeof data },
    };
  }
  if (bundle.dexs.ok) {
    const dexs = bundle.dexs.data as { total30d?: number; total24h?: number };
    bundle.dexs = { ...bundle.dexs, data: { ...bundle.dexs.data, total24h: dexs.total24h ?? 1, total30d: dexs.total30d ?? 1 } as typeof bundle.dexs.data };
  }
  if (bundle.bridgeAggregators.ok) {
    const bridge = bundle.bridgeAggregators.data as { total24h?: number; total7d?: number; total30d?: number };
    bundle.bridgeAggregators = {
      ...bundle.bridgeAggregators,
      data: { ...bundle.bridgeAggregators.data, total24h: bridge.total24h ?? 1, total7d: bridge.total7d ?? 1, total30d: bridge.total30d ?? 1 },
    };
  }
  if (bundle.voloVaults.ok) {
    bundle.voloVaults = {
      ...bundle.voloVaults,
      data: {
        data: bundle.voloVaults.data.data.map((row) => ({ coinPrice: 1, totalShares: 1, ...row })),
      },
    };
  }
  if (bundle.merklOpportunities.ok) {
    bundle.merklOpportunities = {
      ...bundle.merklOpportunities,
      data: bundle.merklOpportunities.data.map((row) => ({ status: "LIVE", ...row })),
    };
  }
  if (bundle.merklCampaigns.ok) {
    bundle.merklCampaigns = {
      ...bundle.merklCampaigns,
      data: bundle.merklCampaigns.data.map((row) => ({ apr: 1, ...row, startTimestamp: row.startTimestamp ?? 1_700_000_000 })),
    };
  }
  if (bundle.onchainPools.ok) {
    bundle.onchainPools = {
      ...bundle.onchainPools,
      data: {
        ...bundle.onchainPools.data,
        pools: bundle.onchainPools.data.pools.map((pool) => ({
          ...pool,
          decimals: pool.decimals ?? 9,
          coin_type: pool.coin_type ?? "0x2::sui::SUI",
        })),
      },
    };
  }
  if (bundle.yields.ok) {
    bundle.yields = {
      ...bundle.yields,
      data: {
        data: bundle.yields.data.data.map((row) => ({
          ...row,
          project: row.project || "suilend",
          symbol: row.symbol || "STUB",
        })),
      },
    };
  }
  return bundle;
}
