import { describe, expect, it } from "vitest";
import { applyLastGood, buildDashboardPayload, rescoreDecisionFromPayload } from "../lib/build-payload";
import { confirmFluidMerklCampaign } from "../lib/war-room";
import type { FetchBundle } from "../lib/fetch-bundle";
import type { DashboardPayload } from "../lib/types";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}

function emptyBundle(): FetchBundle {
  return {
    startedAt: Date.now(),
    chains: fail("down"),
    historicalChainTvl: fail("down"),
    stablecoins: fail("down"),
    dexs: fail("down"),
    suiPrice: fail("down"),
    suiPct1d: fail("down"),
    suiPct7d: fail("down"),
    wormhole7d: fail("down"),
    wormhole30d: fail("down"),
    bridgeAggregators: fail("down"),
    protocols: {},
    fees: fail("down"),
    revenue: fail("down"),
    yields: fail("down"),
    merklOpportunities: fail("down"),
    merklCampaigns: fail("down"),
    naviPools: fail("down"),
    naviStats: fail("down"),
    graphqlUsers: fail("down"),
    graphqlPools: fail("down"),
    onchainPools: fail("down"),
    coinPrices: fail("down"),
    voloVaults: fail("down"),
  };
}

describe("integration round invariants", () => {
  it("cold start with every source down does not show competitor users as Live", () => {
    const payload = buildDashboardPayload(emptyBundle(), "initial");
    for (const row of payload.sections.protocols.data ?? []) {
      if (row.id === "navi") continue;
      expect(row.users.provenance).not.toBe("live");
    }
  });

  it("restores a missing pool by pool_id instead of replacing the whole pools section", () => {
    const previous = buildDashboardPayload(emptyBundle(), "initial");
    const fresh = buildDashboardPayload(emptyBundle(), "manual");
    const kept = {
      ...(previous.sections.pools.data?.[0] ?? {}),
    };
    void kept;
    const metric = (value: number | null) => ({
      value,
      unit: "usd" as const,
      provenance: "live" as const,
      source: "sui_rpc",
      as_of_utc: null,
    });
    const prevRows = [
      { pool_id: "suilend-a", protocol_id: "suilend", asset_symbol: "USDC", provenance: "live", supplied_usd: metric(11), borrows_usd: metric(4), net_available_usd: metric(7) },
      { pool_id: "suilend-b", protocol_id: "suilend", asset_symbol: "USDC", provenance: "live", supplied_usd: metric(22), borrows_usd: metric(5), net_available_usd: metric(17) },
    ];
    const previousPayload = {
      ...previous,
      sections: {
        ...previous.sections,
        pools: {
          ...previous.sections.pools,
          status: "ok",
          data: prevRows as DashboardPayload["sections"]["pools"]["data"],
        },
      },
    } as DashboardPayload;
    const freshPayload = {
      ...fresh,
      sections: {
        ...fresh.sections,
        pools: {
          ...fresh.sections.pools,
          status: "ok",
          data: [{ ...prevRows[0], supplied_usd: metric(null) }] as DashboardPayload["sections"]["pools"]["data"],
        },
      },
    } as DashboardPayload;
    const merged = applyLastGood(freshPayload, previousPayload);
    expect(merged.sections.pools.data?.map((row) => row.pool_id).sort()).toEqual(["suilend-a", "suilend-b"]);
    expect(merged.sections.pools.data?.find((row) => row.pool_id === "suilend-b")?.provenance).toBe("stale");
  });

  it("does not hard-code the Fluid campaign watchlist", () => {
    const result = confirmFluidMerklCampaign({ amount: null, decimals: 9, endTimestamp: null });
    expect(result.budget_sui).toBeNull();
    expect(result.note).not.toMatch(/1,800,000|2027-01-18/);
  });

  it("rescoring a restored payload keeps stale provenance on decision inputs", () => {
    const payload = buildDashboardPayload(emptyBundle(), "manual");
    payload.sections.macro.data = {
      ...(payload.sections.macro.data ?? {}),
      stablecoin_30d_pct: {
        value: -6,
        unit: "pct",
        provenance: "stale",
        source: "defillama",
        as_of_utc: null,
      },
    } as DashboardPayload["sections"]["macro"]["data"];
    const rescored = rescoreDecisionFromPayload(payload);
    expect(
      rescored.decision_engine.pillars.some((pillar) =>
        pillar.sub_metrics.some((metric) => metric.input_value.provenance === "stale"),
      ),
    ).toBe(true);
  });
});
