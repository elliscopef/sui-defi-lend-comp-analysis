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

export const merklListSchema = z.array(z.record(z.string(), z.unknown()));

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
