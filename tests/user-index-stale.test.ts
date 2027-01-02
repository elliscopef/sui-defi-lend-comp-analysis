import { describe, expect, it } from "vitest";
import { applyUserIndex, buildDashboardPayload } from "../lib/build-payload";
import type { FetchBundle } from "../lib/fetch-bundle";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}

describe("stale user badges", () => {
  it("does not let the background user index overwrite a stale competitor badge", () => {
    const bundle = {
      startedAt: Date.now(),
      chains: fail("x"),
      historicalChainTvl: fail("x"),
      stablecoins: fail("x"),
      dexs: fail("x"),
      suiPrice: fail("x"),
      suiPct1d: fail("x"),
      suiPct7d: fail("x"),
      wormhole7d: fail("x"),
      wormhole30d: fail("x"),
      bridgeAggregators: fail("x"),
      protocols: {},
      fees: fail("x"),
      revenue: fail("x"),
      yields: fail("x"),
      merklOpportunities: fail("x"),
      merklCampaigns: fail("x"),
      naviPools: fail("x"),
      naviStats: fail("x"),
      graphqlUsers: fail("x"),
      graphqlPools: fail("x"),
      onchainPools: fail("x"),
      coinPrices: fail("x"),
      voloVaults: fail("x"),
    } as FetchBundle;
    const payload = buildDashboardPayload(bundle, "manual");
    const suilend = payload.sections.protocols.data?.find((row) => row.id === "suilend");
    expect(suilend).toBeTruthy();
    if (!suilend) return;
    suilend.users = { ...suilend.users, provenance: "stale", badge: "Stale", value: 12 };
    const updated = applyUserIndex(payload);
    const after = updated.sections.protocols.data?.find((row) => row.id === "suilend");
    expect(after?.users.provenance).toBe("stale");
    expect(after?.users.badge).toBe("Stale");
    expect(after?.users.value).toBe(12);
  });
});
