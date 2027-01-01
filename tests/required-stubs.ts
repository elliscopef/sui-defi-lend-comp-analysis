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
  return bundle;
}
