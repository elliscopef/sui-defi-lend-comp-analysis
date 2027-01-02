export const ENDPOINTS = {
  chains: "https://api.llama.fi/v2/chains",
  historicalChainTvl: "https://api.llama.fi/v2/historicalChainTvl/Sui",
  stablecoincharts: "https://stablecoins.llama.fi/stablecoincharts/Sui",
  dexs: "https://api.llama.fi/overview/dexs/Sui?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true",
  suiPrice: "https://coins.llama.fi/prices/current/coingecko:sui",
  suiPct1d: "https://coins.llama.fi/percentage/coingecko:sui?period=1d",
  suiPct7d: "https://coins.llama.fi/percentage/coingecko:sui?period=7d",
  bridgesBroken: "https://bridges.llama.fi/bridgevolume/Sui",
  wormhole7d: "https://api.wormholescan.io/api/v1/x-chain-activity?timeSpan=7d&by=notional",
  wormhole30d: "https://api.wormholescan.io/api/v1/x-chain-activity?timeSpan=30d&by=notional",
  bridgeAggregators:
    "https://api.llama.fi/overview/bridge-aggregators/Sui?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true",
  protocol: (slug: string) => `https://api.llama.fi/protocol/${slug}`,
  fees: "https://api.llama.fi/overview/fees/Sui?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true&dataType=dailyFees",
  revenue:
    "https://api.llama.fi/overview/fees/Sui?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true&dataType=dailyRevenue",
  yields: "https://yields.llama.fi/pools",
  merklOpportunities:
    "https://api.merkl.xyz/v4/opportunities?chainId=5&status=LIVE&items=100",
  merklCampaigns: "https://api.merkl.xyz/v4/campaigns?chainId=5&status=LIVE&items=100",
  naviPools: "https://open-api.naviprotocol.io/api/navi/pools",
  naviStats: "https://open-api.naviprotocol.io/api/navi/stats",
  voloVaults: "https://open-api.naviprotocol.io/api/volo/vaults",
  suiGraphql: "https://graphql.mainnet.sui.io/graphql",
} as const;

export const TIMEOUTS = {
  chains: 4000,
  historicalChainTvl: 5000,
  stablecoincharts: 4000,
  dexs: 5000,
  suiPrice: 3000,
  suiPct: 3000,
  wormhole: 4000,
  bridgeAggregators: 5000,
  protocol: 6000,
  fees: 5000,
  yields: 8000,
  merkl: 4000,
  navi: 5000,
  graphql: 5000,
} as const;

export const PROTOCOL_FETCH_SLUGS = [
  "navi-lending",
  "suilend",
  "fluid-lending",
  "current-lending",
  "volo-lst",
  "volo-vault",
  "navi-curator",
] as const;

export const GQL_PROTOCOL_USERS = `query ProtocolOnchainUserCounts {
  naviStorage: object(address: "0xbb4e2f4b6205c2e2a2db47aeb4f830796ec7c005f88537ee775986639bc442fe") {
    asMoveObject { contents { json } }
  }
  suilendMarket: object(address: "0x84030d26d85eaa7035084a057f2f11f701b7e2e4eda87551becbc7c97505ece1") {
    asMoveObject { contents { json } }
  }
}`;

export const GQL_NAVI_POOLS = `query NaviPerPoolCounts {
  address(address: "0xe6d4c6610b86ce7735ea754596d71d72d10c7980b5052fc3c8cdf8d09fea9b4b") {
    dynamicFields(first: 50) {
      nodes {
        value {
          ... on MoveValue { json }
        }
      }
    }
  }
}`;
