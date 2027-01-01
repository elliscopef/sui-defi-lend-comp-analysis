import { z } from "zod";

export const chainsSchema = z.array(
  z.object({
    name: z.string(),
    tvl: z.number(),
  }).passthrough(),
);

export const yieldsSchema = z.object({
  data: z.array(
    z.object({
      pool: z.string(),
      project: z.string(),
      symbol: z.string(),
      chain: z.string(),
      poolMeta: z.string().nullable().optional(),
      tvlUsd: z.number().nullable().optional(),
      apyBase: z.number().nullable().optional(),
      apyReward: z.number().nullable().optional(),
      apy: z.number().nullable().optional(),
      underlyingTokens: z.array(z.string()).nullable().optional(),
    }).passthrough(),
  ),
});

export const naviPoolsSchema = z.object({
  data: z.array(
    z.object({
      id: z.number(),
      totalSupplyAmount: z.union([z.string(), z.number()]),
      borrowedAmount: z.union([z.string(), z.number()]),
    }).passthrough(),
  ),
}).passthrough();

export const naviStatsSchema = z.object({
  data: z.object({
    tvl: z.number().optional(),
    totalBorrowUsd: z.number().optional(),
    userAmount: z.number().optional(),
    interactionUserAmount: z.number().optional(),
  }).passthrough(),
}).passthrough();

export const merklOpportunitySchema = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    apr: z.number().optional(),
    tvl: z.number().optional(),
    dailyRewards: z.number().optional(),
    protocol: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const merklCampaignSchema = z
  .object({
    campaignId: z.string(),
    startTimestamp: z.number(),
    endTimestamp: z.number(),
    amount: z.union([z.string(), z.number()]),
    opportunityId: z.string().optional(),
    type: z.string().optional(),
  })
  .passthrough();

export const merklOpportunitiesSchema = z.array(merklOpportunitySchema);
export const merklCampaignsSchema = z.array(merklCampaignSchema);
export const merklListSchema = merklCampaignsSchema;

export const llamaProtocolSchema = z
  .object({
    currentChainTvls: z.record(z.string(), z.number()).optional(),
    chainTvls: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export const historicalChainTvlSchema = z.array(
  z.object({
    date: z.number(),
    tvl: z.number(),
  }).passthrough(),
);

export const stablecoinsSchema = z.array(
  z.object({
    date: z.union([z.string(), z.number()]),
  }).passthrough(),
);

export const voloVaultsSchema = z.object({
  data: z.array(
    z.object({
      totalStakedUsd: z.number().nullable().optional(),
    }).passthrough(),
  ),
}).passthrough();

const optionalNumber = z.number().nullable().optional();

/** DefiLlama overview totals (DEX volume). Missing totals stay Unavailable downstream. */
export const dexsSchema = z
  .object({
    total24h: optionalNumber,
    total7d: optionalNumber,
    change_7d: optionalNumber,
  })
  .passthrough();

export const bridgeAggregatorsSchema = z
  .object({
    total24h: optionalNumber,
    total7d: optionalNumber,
    total30d: optionalNumber,
  })
  .passthrough();

export const suiPriceSchema = z
  .object({
    coins: z.record(
      z.string(),
      z.object({ price: z.number(), timestamp: optionalNumber }).passthrough(),
    ),
  })
  .passthrough();

export const suiPctSchema = z
  .object({
    coins: z.record(z.string(), z.number().nullable()),
  })
  .passthrough();

const wormholeVolume = z.union([z.string(), z.number()]).nullable().optional();

export const wormholeSchema = z
  .object({
    txs: z
      .array(
        z
          .object({
            chain: optionalNumber,
            volume: wormholeVolume,
            destinations: z
              .array(z.object({ chain: optionalNumber, volume: wormholeVolume }).passthrough())
              .nullable()
              .optional(),
          })
          .passthrough(),
      )
      .nullable()
      .optional(),
  })
  .passthrough();

/** DefiLlama fees / revenue overview: a per-protocol list keyed by slug. */
export const llamaOverviewSchema = z
  .object({
    protocols: z
      .array(
        z
          .object({
            slug: z.string().nullable().optional(),
            total24h: optionalNumber,
            total7d: optionalNumber,
            total30d: optionalNumber,
          })
          .passthrough(),
      )
      .nullable()
      .optional(),
  })
  .passthrough();

export const feesSchema = llamaOverviewSchema;
export const revenueSchema = llamaOverviewSchema;

/**
 * Sui GraphQL envelope. `data` must be an object; the dynamic-field node list,
 * when present, must be an array of objects so per-pool iteration cannot throw.
 */
export const graphqlResponseSchema = z
  .object({
    data: z
      .object({
        address: z
          .object({
            dynamicFields: z
              .object({
                nodes: z
                  .array(
                    z
                      .object({
                        value: z
                          .object({ json: z.record(z.string(), z.unknown()).nullable().optional() })
                          .passthrough()
                          .nullable()
                          .optional(),
                      })
                      .passthrough(),
                  )
                  .nullable()
                  .optional(),
              })
              .passthrough()
              .nullable()
              .optional(),
          })
          .passthrough()
          .nullable()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

/** coins.llama.fi/prices/current: a coin with no usable price is skipped, not a failure. */
export const coinPricesResponseSchema = z
  .object({
    coins: z
      .record(z.string(), z.object({ price: z.number().nullable().optional() }).passthrough().nullable())
      .nullable()
      .optional(),
  })
  .passthrough();

export const coinPricesSchema = z.record(z.string(), z.number());

export function validateOrFail<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
): { ok: true; data: T } | { ok: false; error: string } {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, error: `${label} malformed: ${parsed.error.issues[0]?.message ?? "invalid shape"}` };
  }
  return { ok: true, data: parsed.data };
}
