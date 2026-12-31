import { beforeEach, describe, expect, it } from "vitest";
import { applyLastGood, buildDashboardPayload, markStale } from "../lib/build-payload";
import { resetLocalDbForTests } from "../lib/db";
import {
  loadSourceLastGood,
  persistSuccessfulSources,
  resetLastGoodMemory,
  saveSourceLastGood,
} from "../lib/last-good-store";
import { isPersistablePriceMap, mergeCoinPrices } from "../lib/price-fallback";
import type { FetchBundle } from "../lib/fetch-bundle";
import type { PoolRow } from "../lib/types";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}
function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}

function prices(count: number): Record<string, number> {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`0xcoin${i}`, 1 + i / 100]));
}

function competitorRows(count: number): PoolRow[] {
  const healthy = buildDashboardPayload(healthyBundle(count), "initial");
  return (healthy.sections.pools.data ?? []).filter((row) => row.protocol_id !== "navi");
}

function healthyBundle(competitorCount: number): FetchBundle {
  const yields = Array.from({ length: competitorCount }, (_, i) => ({
    pool: `suilend-${i}`,
    project: "suilend",
    symbol: `A${i}`,
    chain: "Sui",
    poolMeta: null,
    tvlUsd: 1_000_000,
    apyBase: 2,
    apyReward: 0.1,
    apy: 2.1,
  }));
  const pools = yields.map((row, i) => ({
    protocol_id: "suilend" as const,
    symbol: row.symbol,
    coin_type: `0xcoin${i}`,
    supplied_native: 1000,
    borrowed_native: 400,
    available_native: 600,
    decimals: 6,
    method: "fixture",
  }));
  return {
    startedAt: Date.now(),
    chains: fail("unused"),
    historicalChainTvl: fail("unused"),
    stablecoins: fail("unused"),
    dexs: fail("unused"),
    suiPrice: fail("unused"),
    suiPct1d: fail("unused"),
    suiPct7d: fail("unused"),
    wormhole7d: fail("unused"),
    wormhole30d: fail("unused"),
    bridgeAggregators: fail("unused"),
    protocols: {
      suilend: ok({ currentChainTvls: { Sui: 90_000_000, "Sui-borrowed": 42_000_000 } }),
    },
    fees: fail("unused"),
    revenue: fail("unused"),
    yields: ok({ data: yields }),
    merklOpportunities: ok([]),
    merklCampaigns: ok([]),
    naviPools: fail("unused"),
    naviStats: fail("unused"),
    graphqlUsers: fail("unused"),
    graphqlPools: fail("unused"),
    onchainPools: ok({ pools, errors: [] }),
    coinPrices: ok(prices(competitorCount)),
    voloVaults: fail("unused"),
  };
}

describe("coin price last-good", () => {
  beforeEach(async () => {
    resetLastGoodMemory();
    await resetLocalDbForTests();
  });

  it("healthy run then every source 503 keeps 32 competitor supplied USD stale and saved prices at 63", async () => {
    const healthy = buildDashboardPayload(healthyBundle(32), "initial");
    const rows = (healthy.sections.pools.data ?? []).filter((row) => row.protocol_id !== "navi");
    expect(rows).toHaveLength(32);
    expect(rows.every((row) => row.supplied_usd.value !== null)).toBe(true);
    await saveSourceLastGood("coinPrices", prices(63), "2026-12-31T00:00:00.000Z");
    await saveSourceLastGood("poolRows", healthy.sections.pools.data, "2026-12-31T00:00:00.000Z");

    await persistSuccessfulSources(
      [["coinPrices", ok({})]],
      "2026-12-31T01:00:00.000Z",
    );
    resetLastGoodMemory();
    const saved = await loadSourceLastGood("coinPrices");
    expect(Object.keys((saved?.data ?? {}) as Record<string, number>)).toHaveLength(63);
    expect(isPersistablePriceMap({}, 63)).toBe(false);

    const failed = healthyBundle(32);
    failed.yields = fail("yields 503");
    failed.onchainPools = fail("onchain 503");
    failed.coinPrices = fail("prices 503");
    const fresh = buildDashboardPayload(failed, "manual");
    const previous = {
      ...fresh,
      sections: {
        ...fresh.sections,
        pools: { ...fresh.sections.pools, data: rows, fetchedAt: "2026-12-31T00:00:00.000Z" },
      },
    };
    const merged = applyLastGood(fresh, previous);
    const restored = (merged.sections.pools.data ?? []).filter((row) => row.protocol_id !== "navi");
    expect(restored).toHaveLength(32);
    expect(restored.every((row) => row.supplied_usd.value !== null)).toBe(true);
    expect(restored.every((row) => row.supplied_usd.provenance === "stale")).toBe(true);
  });

  it("only on-chain reads failing restores competitor supplied USD from last-good", async () => {
    const healthy = buildDashboardPayload(healthyBundle(32), "initial");
    const previousRows = healthy.sections.pools.data ?? [];
    await saveSourceLastGood("coinPrices", prices(63), "2026-12-31T00:00:00.000Z");

    const partial = mergeCoinPrices(prices(8), prices(63));
    expect(partial.merged).toBe(true);
    expect(Object.keys(partial.prices)).toHaveLength(63);
    expect(isPersistablePriceMap(prices(8), 63)).toBe(false);

    const failed = healthyBundle(32);
    failed.onchainPools = fail("onchain 503");
    failed.coinPrices = ok(prices(8));
    const fresh = buildDashboardPayload(failed, "manual");
    const competitors = (fresh.sections.pools.data ?? []).filter((row) => row.protocol_id !== "navi");
    expect(competitors.some((row) => row.supplied_usd.value === null)).toBe(true);

    const merged = applyLastGood(fresh, healthy);
    const restored = (merged.sections.pools.data ?? []).filter((row) => row.protocol_id !== "navi");
    expect(restored).toHaveLength(32);
    expect(restored.every((row) => row.supplied_usd.value !== null)).toBe(true);
    expect(restored.every((row) => row.supplied_usd.provenance === "stale")).toBe(true);
    expect(previousRows.length).toBeGreaterThan(0);
  });
});

describe("borrow shares and users staleness", () => {
  it("does not renormalize borrow shares when one protocol borrow is missing", () => {
    const bundle = healthyBundle(2);
    bundle.protocols["navi-lending"] = ok({ currentChainTvls: { Sui: 50, "Sui-borrowed": 20 } });
    bundle.protocols.suilend = fail("suilend 503");
    bundle.protocols["fluid-lending"] = ok({ currentChainTvls: { Sui: 40, "Sui-borrowed": 10 } });
    bundle.protocols["current-lending"] = ok({ currentChainTvls: { Sui: 30, "Sui-borrowed": 10 } });
    const payload = buildDashboardPayload(bundle, "manual");
    expect(payload.sections.protocols.data?.every((row) => row.borrow_share_pct.value === null)).toBe(true);
  });

  it("marks user metrics stale", () => {
    const payload = buildDashboardPayload(healthyBundle(1), "manual");
    const stale = markStale(payload.sections.users.data);
    expect(stale?.navi_active_users.provenance === "live").toBe(false);
  });
});

void competitorRows;
