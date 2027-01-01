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

export const llamaOverviewSchema = z
  .object({
    protocols: z
      .array(
        z
          .object({
            slug: z.string().optional(),
            total24h: z.number().nullable().optional(),
            total7d: z.number().nullable().optional(),
            total30d: z.number().nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
    total24h: z.number().nullable().optional(),
    total7d: z.number().nullable().optional(),
    total30d: z.number().nullable().optional(),
    change_1d: z.number().nullable().optional(),
    change_7d: z.number().nullable().optional(),
  })
  .passthrough();

export const suiPriceSchema = z
  .object({
    coins: z.record(
      z.string(),
      z
        .object({
          price: z.number(),
          timestamp: z.number().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const suiPctSchema = z
  .object({
    coins: z.record(z.string(), z.number()),
  })
  .passthrough();

export const wormholeSchema = z
  .object({
    txs: z
      .array(
        z
          .object({
            chain: z.number().optional(),
            volume: z.union([z.string(), z.number()]).optional(),
            destinations: z
              .array(
                z
                  .object({
                    chain: z.number().optional(),
                    volume: z.union([z.string(), z.number()]).optional(),
                  })
                  .passthrough(),
              )
              .optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

export const graphqlUsersSchema = z
  .object({
    data: z
      .object({
        naviStorage: z.unknown().optional(),
        suilendMarket: z.unknown().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const graphqlPoolsSchema = z
  .object({
    data: z
      .object({
        address: z
          .object({
            dynamicFields: z
              .object({
                nodes: z.array(z.unknown()).optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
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
