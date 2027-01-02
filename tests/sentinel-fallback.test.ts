import { beforeEach, describe, expect, it } from "vitest";
import { applyLastGood, buildDashboardPayload, markStale } from "../lib/build-payload";
import { validateOrFail, historicalChainTvlSchema, stablecoinsSchema, naviPoolsSchema } from "../lib/schema";
import {
  loadSourceLastGood,
  persistSuccessfulSources,
  resetLastGoodMemory,
  restoreFailedSources,
  saveSourceLastGood,
} from "../lib/last-good-store";
import { resetLocalDbForTests } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import type { DashboardPayload, PoolRow } from "../lib/types";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}
function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}

function protocol(tvl: number, borrowed: number) {
  return ok({ currentChainTvls: { Sui: tvl, "Sui-borrowed": borrowed } });
}

function healthyBundle(): FetchBundle {
  return {
    startedAt: Date.now(),
    chains: ok([{ name: "Sui", tvl: 400_000_000 }]),
    historicalChainTvl: ok([
      { date: 1_700_000_000, tvl: 390_000_000 },
      { date: 1_700_600_000, tvl: 400_000_000 },
    ]),
    stablecoins: ok([{ date: 1_700_600_000, totalCirculatingUSD: { peggedUSD: 500_000_000 } }]),
    dexs: ok({ total24h: 1 }),
    suiPrice: ok({ coins: { "coingecko:sui": { price: 1, timestamp: 1 } } }),
    suiPct1d: ok({ coins: { "coingecko:sui": 1 } }),
    suiPct7d: ok({ coins: { "coingecko:sui": 1 } }),
    wormhole7d: ok({ txs: [] }),
    wormhole30d: ok({ txs: [] }),
    bridgeAggregators: ok({ total7d: 1 }),
    protocols: {
      "navi-lending": protocol(59_600_000, 37_000_000),
      suilend: protocol(90_000_000, 42_000_000),
      "fluid-lending": ok({
        currentChainTvls: { Sui: 82_000_000 },
        chainTvls: { Sui: { tvl: [{ date: 1, totalLiquidityUSD: 82_000_000 }] } },
      }),
      "current-lending": protocol(43_000_000, 55_000_000),
    },
    fees: ok({ protocols: [] }),
    revenue: ok({ protocols: [] }),
    yields: ok({
      data: [
        {
          pool: "suilend-usdc",
          project: "suilend",
          symbol: "USDC",
          chain: "Sui",
          poolMeta: "Main Market",
          tvlUsd: 9_000_000,
          apyBase: 2.9,
          apyReward: 0.2,
          apy: 3.1,
        },
        {
          pool: "current-usdc",
          project: "current",
          symbol: "USDC",
          chain: "Sui",
          poolMeta: "MainMarket",
          tvlUsd: 8_000_000,
          apyBase: 2.1,
          apyReward: 1,
          apy: 3.1,
        },
      ],
    }),
    merklOpportunities: ok([]),
    merklCampaigns: ok([]),
    naviPools: ok({
      data: [
        {
          id: 10,
          totalSupplyAmount: "1000000000",
          borrowedAmount: "500000000",
          token: { symbol: "USDC" },
          oracle: { price: "1" },
          supplyIncentiveApyInfo: { vaultApr: "6.7", boostedApr: "0", apy: "6.7" },
        },
      ],
    }),
    naviStats: ok({ data: { tvl: 85_000_000, userAmount: 10 } }),
    graphqlUsers: fail("unused"),
    graphqlPools: fail("unused"),
    onchainPools: ok({
      pools: [
        {
          protocol_id: "suilend",
          symbol: "USDC",
          coin_type: "0x2::usdc::USDC",
          supplied_native: 10,
          borrowed_native: 4,
          available_native: 6,
          decimals: 6,
          method: "fixture",
        },
        {
          protocol_id: "suilend",
          symbol: "USDC",
          coin_type: "0x2::usdc::USDC",
          supplied_native: 1,
          borrowed_native: 0,
          available_native: 1,
          decimals: 6,
          method: "isolated fixture",
        },
      ],
      errors: [],
    }),
    coinPrices: ok({ "0x2::usdc::USDC": 1 }),
    voloVaults: ok({ data: [{ totalStakedUsd: 3_700_000 }] }),
  };
}

function failedBundle(): FetchBundle {
  const healthy = healthyBundle();
  const failed = { ...healthy, protocols: {} as FetchBundle["protocols"] };
  for (const key of Object.keys(healthy) as Array<keyof FetchBundle>) {
    if (key === "startedAt" || key === "protocols") continue;
    (failed as Record<string, unknown>)[key] = fail(`${String(key)} 503`);
  }
  for (const slug of Object.keys(healthy.protocols)) failed.protocols[slug] = fail(`${slug} 503`);
  return failed;
}

function liveSupplied(payload: DashboardPayload): number {
  return (payload.sections.pools.data ?? []).filter((row: PoolRow) => row.supplied_usd.provenance === "live").length;
}

describe("SENTINEL fallback mock sequences", () => {
  it("markStale recurses into nested pool metrics", () => {
    const healthy = buildDashboardPayload(healthyBundle(), "initial");
    const stale = markStale(healthy.sections.pools.data);
    expect(stale?.length).toBeGreaterThan(0);
    expect(stale?.some((row) => row.supplied_usd.provenance === "live")).toBe(false);
    expect(stale?.some((row) => row.supplied_usd.value !== null && row.supplied_usd.provenance === "stale")).toBe(true);
    expect(stale?.some((row) => row.provenance === "live")).toBe(false);
  });

  it("all sources 503 restores protocol TVL and pool rows as stale", () => {
    const previous = buildDashboardPayload(healthyBundle(), "initial");
    const fresh = buildDashboardPayload(failedBundle(), "manual");
    expect(fresh.sections.protocols.data?.every((row) => row.tvl_usd.value === null)).toBe(true);
    const merged = applyLastGood(fresh, previous);
    expect(merged.sections.protocols.data?.every((row) => row.tvl_usd.value !== null)).toBe(true);
    expect(merged.sections.protocols.data?.every((row) => row.tvl_usd.provenance === "stale")).toBe(true);
    expect(merged.sections.pools.data?.length).toBe(previous.sections.pools.data?.length);
    expect(liveSupplied(merged)).toBe(0);
    expect(merged.sections.protocols.status).toBe("degraded");
  });

  it("yields failure keeps the last-good pool set and does not add isolated markets", () => {
    const previous = buildDashboardPayload(healthyBundle(), "initial");
    const freshBundle = healthyBundle();
    freshBundle.yields = fail("yields 503");
    const fresh = buildDashboardPayload(freshBundle, "manual");
    expect((fresh.sections.pools.data ?? []).some((row) => row.protocol_id !== "navi")).toBe(false);
    const merged = applyLastGood(fresh, previous);
    expect(merged.sections.pools.data?.map((row) => row.pool_id).sort()).toEqual(
      previous.sections.pools.data?.map((row) => row.pool_id).sort(),
    );
    expect(merged.sections.pools.status).toBe("degraded");
  });

  it("missing Suilend TVL leaves every TVL share unavailable and status partial", () => {
    const bundle = healthyBundle();
    bundle.protocols.suilend = fail("suilend 503");
    const payload = buildDashboardPayload(bundle, "manual");
    expect(payload.sections.protocols.data?.every((row) => row.tvl_share_pct.value === null)).toBe(true);
    expect(payload.overallStatus).toBe("partial");
    const navi = payload.sections.protocols.data?.find((row) => row.id === "navi");
    expect(navi?.tvl_share_pct.provenance).toBe("unavailable");
  });

  it("missing NAVI TVL does not renormalize Suilend share", () => {
    const bundle = healthyBundle();
    bundle.protocols["navi-lending"] = fail("navi-lending 503");
    const payload = buildDashboardPayload(bundle, "manual");
    const suilend = payload.sections.protocols.data?.find((row) => row.id === "suilend");
    expect(suilend?.tvl_share_pct.value).toBeNull();
    expect(payload.overallStatus).toBe("partial");
  });

  it("malformed NAVI pools keep last-good NAVI rows marked stale", () => {
    expect(validateOrFail(naviPoolsSchema, { data: {} }, "navi pools").ok).toBe(false);
    const previous = buildDashboardPayload(healthyBundle(), "initial");
    const bundle = healthyBundle();
    bundle.naviPools = fail("navi pools malformed: expected array");
    const fresh = buildDashboardPayload(bundle, "manual");
    expect((fresh.sections.pools.data ?? []).some((row) => row.protocol_id === "navi")).toBe(false);
    const merged = applyLastGood(fresh, previous);
    const naviRows = merged.sections.pools.data?.filter((row) => row.protocol_id === "navi") ?? [];
    expect(naviRows.length).toBeGreaterThan(0);
    expect(naviRows.every((row) => row.supplied_usd.provenance === "stale")).toBe(true);
  });

  it("rejects historicalChainTvl and stablecoins objects", () => {
    expect(validateOrFail(historicalChainTvlSchema, { tvl: 1 }, "historicalChainTvl").ok).toBe(false);
    expect(validateOrFail(stablecoinsSchema, { pegged: 1 }, "stablecoins").ok).toBe(false);
    const bundle = healthyBundle();
    bundle.historicalChainTvl = ok({ tvl: 1 } as never);
    bundle.stablecoins = ok({ pegged: 1 } as never);
    expect(() => buildDashboardPayload(bundle, "manual")).not.toThrow();
  });

  it("total source failure does not leave protocols ok with null TVL", () => {
    const payload = buildDashboardPayload(failedBundle(), "manual");
    expect(payload.sections.protocols.status).not.toBe("ok");
    expect(payload.overallStatus).not.toBe("ok");
  });

  it("Merkl empty object does not name a campaign FLUID_SUI_LENDING", () => {
    const bundle = healthyBundle();
    bundle.merklCampaigns = ok([
      {
        campaignId: "c1",
        opportunityId: "missing",
        type: "FLUID_SUI_LENDING",
        startTimestamp: 1,
        endTimestamp: Math.floor(Date.now() / 1000) + 86400,
        amount: "1",
      },
    ] as never);
    bundle.merklOpportunities = fail("merkl opportunities malformed");
    const payload = buildDashboardPayload(bundle, "manual");
    expect(payload.sections.subsidies.data?.some((c) => c.name === "FLUID_SUI_LENDING")).toBe(false);
  });

  it("subsidy reason says no live campaign when Merkl succeeded", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    const suilend = payload.sections.protocols.data?.find((row) => row.id === "suilend");
    expect(suilend?.subsidy_usd_per_day.reason).toBe("No live Merkl campaign for this protocol");
  });
});

describe("persisted per-source last-good", () => {
  beforeEach(async () => {
    resetLastGoodMemory();
    await resetLocalDbForTests();
  });

  it("survives an in-memory reset by reading the durable store", async () => {
    await saveSourceLastGood("naviPools", { data: [{ id: 10 }] }, "2026-12-31T00:00:00.000Z");
    resetLastGoodMemory();
    const loaded = await loadSourceLastGood("naviPools");
    expect(loaded?.data).toEqual({ data: [{ id: 10 }] });
  });

  it("does not overwrite a successful source with a later failure", async () => {
    await persistSuccessfulSources(
      [["yields", ok({ data: [{ pool: "a" }] })]],
      "2026-12-31T00:00:00.000Z",
    );
    await persistSuccessfulSources([["yields", fail("yields 503")]], "2026-12-31T01:00:00.000Z");
    resetLastGoodMemory();
    const loaded = await loadSourceLastGood("yields");
    expect(loaded?.data).toEqual({ data: [{ pool: "a" }] });
    const restored = await restoreFailedSources({ yields: fail("yields 503") }, ["yields"]);
    expect(restored.staleKeys).toEqual(["yields"]);
    const restoredYields = restored.bundle.yields as unknown as { ok: true; data: unknown };
    expect(restoredYields.ok).toBe(true);
    expect(restoredYields.data).toEqual({ data: [{ pool: "a" }] });
  });
});
